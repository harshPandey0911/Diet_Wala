import crypto from 'crypto';
import ms from 'ms';
import { FoodOtp } from './otp.model.js';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { SmsDeliveryError, ValidationError } from '../auth/errors.js';
import { isTestOtpPhone, TEST_OTP_CODE } from '../auth/testOtpAccounts.js';

/**
 * True when this number gets the fixed OTP instead of a generated one: either the
 * development-only global switch is on, or it is one of the explicit demo/QA numbers
 * (see testOtpAccounts.js), which also applies in production.
 */
const isDefaultOtpPhone = (phone) => {
    if (isTestOtpPhone(phone)) return true;
    return config.nodeEnv !== 'production' && config.useDefaultOtp;
};
const hashOtp = (phone, otp) => crypto
    .createHmac('sha256', config.jwtAccessSecret)
    .update(`${phone}:${otp}`)
    .digest('hex');

const generateOtpCode = () => {
    const code = crypto.randomInt(100000, 999999);
    return String(code);
};

/**
 * Sends SMS via MSG91 API
 * @param {string} phone - 10-digit mobile number
 * @param {string} otp
 */
const sendSmsViaMsg91 = async (phone, otp) => {
    try {
        // Normalize phone: strip non-digits, ensure 91 country code prefix
        const digits = String(phone || '').replace(/\D/g, '');
        let msisdn = digits;
        if (msisdn.length === 10) {
            msisdn = `91${msisdn}`;
        } else if (!msisdn.startsWith('91')) {
            msisdn = `91${msisdn}`;
        }

        // MSG91 API
        const url = new URL('https://control.msg91.com/api/v5/otp');
        url.searchParams.append('template_id', config.msg91TemplateId);
        url.searchParams.append('mobile', msisdn);
        url.searchParams.append('authkey', config.msg91AuthKey);
        url.searchParams.append('otp', otp);

        logger.info(`[SMS] Sending OTP to ${msisdn} via MSG91...`);
        const response = await fetch(url.toString(), { method: 'POST' });
        const resultText = await response.text();
        logger.info(`[SMS] Raw response for ${msisdn}: ${resultText}`);

        let parsed = null;
        try { parsed = JSON.parse(resultText); } catch (_) { }

        if (parsed && parsed.type === 'error') {
            const errMsg = `MSG91 ERROR for ${phone}: ${parsed.message || resultText}`;
            logger.error(errMsg);
            // eslint-disable-next-line no-console
            console.error(`❌ [SMS ERROR] ${errMsg}`);
        } else if (!response.ok) {
            logger.error(`SMS API HTTP error for ${phone}: ${response.status} – ${resultText}`);
        } else {
            logger.info(`✅ SMS sent successfully to ${msisdn} via MSG91`);
        }
    } catch (error) {
        logger.error(`Error sending SMS to ${phone} via MSG91: ${error.message}`);
        // Do NOT throw — OTP is already stored in DB; SMS failure should not block the flow
    }
};

const SMS_INDIA_HUB_DEFAULT_URL = 'https://cloud.smsindiahub.in';
// Longer than the relay Worker's own 12s timeout, shorter than the apps' 30s request timeout.
const SMS_INDIA_HUB_TIMEOUT_MS = 20000;

/**
 * Sends the OTP SMS via SMSIndiaHub (POST /api/mt/SendSMS, JSON) and throws SmsDeliveryError
 * unless the provider accepted it.
 * SMS_INDIA_HUB_URL can point at a relay (Cloudflare Worker) when this server cannot reach
 * SMSIndiaHub directly; without it the request goes straight to cloud.smsindiahub.in.
 * The message must match the DLT-approved template text exactly, otherwise the operator drops it.
 * @param {string} phone - mobile number, with or without country code
 * @param {string} otp
 */
const sendSmsViaSmsIndiaHub = async (phone, otp) => {
    const { smsIndiaHubApiKey, smsIndiaHubSenderId, smsIndiaHubChannel, smsIndiaHubRoute,
        smsIndiaHubEntityId, smsIndiaHubTemplateId, smsIndiaHubOtpText } = config;

    const missing = [
        ['SMSINDIAHUB_API_KEY', smsIndiaHubApiKey],
        ['SMSINDIAHUB_SENDER_ID', smsIndiaHubSenderId],
        ['SMSINDIAHUB_TEMPLATE_ID', smsIndiaHubTemplateId],
        ['SMSINDIAHUB_OTP_TEXT', smsIndiaHubOtpText],
    ].filter(([, value]) => !value).map(([name]) => name);
    if (missing.length) {
        logger.error(`[SMS] SMSIndiaHub is not configured, missing: ${missing.join(', ')}`);
        throw new SmsDeliveryError();
    }

    const msisdn = `91${String(phone || '').replace(/\D/g, '').slice(-10)}`;
    const maskedPhone = `******${msisdn.slice(-4)}`;
    // {app} = brand name variable(s), {otp}/{#var#} = the OTP (a template may hold several variables)
    const text = String(smsIndiaHubOtpText)
        .replace(/\{app\}/gi, process.env.SMSINDIAHUB_APP_NAME || 'DietVala')
        .replace(/\{#var#\}|\{otp\}/gi, otp);

    const body = {
        Account: {
            APIKey: smsIndiaHubApiKey,
            SenderId: smsIndiaHubSenderId,
            Channel: String(smsIndiaHubChannel),
            DCS: 0,
            FlashMessage: 0,
            ...(smsIndiaHubRoute ? { Route: Number(smsIndiaHubRoute) } : {}),
            ...(smsIndiaHubEntityId ? { EntityId: smsIndiaHubEntityId } : {}),
        },
        Messages: [
            {
                Number: msisdn,
                Text: text,
                DLTTemplateId: smsIndiaHubTemplateId,
            },
        ],
    };

    let response;
    let parsed = null;
    try {
        const baseUrl = String(process.env.SMS_INDIA_HUB_URL || '').trim() || SMS_INDIA_HUB_DEFAULT_URL;
        response = await fetch(new URL('/api/mt/SendSMS', baseUrl), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(SMS_INDIA_HUB_TIMEOUT_MS),
        });
        const resultText = await response.text();
        try { parsed = JSON.parse(resultText); } catch (_) { /* plain text means an error */ }
    } catch (error) {
        // No retry here: after a timeout the SMS may still arrive, and a retry could send two.
        logger.error(`[SMS] SMSIndiaHub request failed for ${maskedPhone}: ${error.cause?.code || error.name}`);
        throw new SmsDeliveryError();
    }

    // SMSIndiaHub answers HTTP 200 even when it refuses the SMS; only ErrorCode "000" means accepted.
    if (!response.ok || String(parsed?.ErrorCode) !== '000') {
        logger.error(`[SMS] SMSIndiaHub refused SMS for ${maskedPhone}: HTTP ${response.status}, code ${parsed?.ErrorCode || 'none'}`);
        throw new SmsDeliveryError();
    }
    logger.info(`[SMS] Accepted by SMSIndiaHub for ${maskedPhone} (JobId: ${parsed.JobId})`);
};

export const createOrUpdateOtp = async (phone, purpose = 'login') => {
    const existing = await FoodOtp.findOne({ phone, purpose }).select('+otpHash +otp');
    const now = new Date();

    // Rate Limiting Logic.
    // Demo/QA numbers are exempt: their code never changes, so throttling requests only
    // locks the tester out without protecting anything.
    if (existing && !isTestOtpPhone(phone)) {
        const windowMs = (config.otpRateWindow || 600) * 1000;
        const isInWindow = now - existing.lastRequestAt < windowMs;
        if (now - existing.lastRequestAt < 60 * 1000) {
            throw new ValidationError('Please wait before requesting another OTP.');
        }

        if (isInWindow) {
            if (existing.requestCount >= (config.otpRateLimit || 3)) {
                logger.warn(`Rate limit exceeded for phone ${phone}`);
                throw new ValidationError(`Too many OTP requests. Please try again after ${Math.ceil(windowMs / 60000)} minutes.`);
            }
            existing.requestCount += 1;
        } else {
            // Reset count if window has passed
            existing.requestCount = 1;
        }
    }

    let otp;
    if (isTestOtpPhone(phone)) {
        otp = TEST_OTP_CODE;
        logger.info(`[OTP] Fixed demo OTP issued for ${phone} (no SMS sent)`);
    } else if (isDefaultOtpPhone(phone)) {
        otp = TEST_OTP_CODE;
        logger.info('Default OTP mode enabled for development');
    } else {
        otp = generateOtpCode();
    }

    // Expiry calculation: prioritize seconds, then minutes, then fallback to MS string
    let ttlMs;
    if (config.otpExpirySeconds) {
        ttlMs = config.otpExpirySeconds * 1000;
    } else if (config.otpExpiryMinutes) {
        ttlMs = config.otpExpiryMinutes * 60 * 1000;
    } else {
        ttlMs = ms(config.otpExpiry || '5m');
    }
    const expiresAt = new Date(now.getTime() + ttlMs);

    if (existing) {
        existing.otp = undefined;
        existing.otpHash = hashOtp(phone, otp);
        existing.expiresAt = expiresAt;
        existing.attempts = 0;
        existing.lastRequestAt = now;
        await existing.save();
    } else {
        await FoodOtp.create({
            phone,
            purpose,
            otpHash: hashOtp(phone, otp),
            expiresAt,
            requestCount: 1,
            lastRequestAt: now
        });
    }

    // Only send SMS if not in default OTP mode
    if (!isDefaultOtpPhone(phone)) {
        if (config.smsProvider === 'smsindiahub') {
            try {
                await sendSmsViaSmsIndiaHub(phone, otp);
            } catch (error) {
                // Lift the 60s resend cooldown so the user can try again straight away.
                // requestCount is kept, so the overall rate limit still applies.
                await FoodOtp.updateOne(
                    { phone, purpose },
                    { lastRequestAt: new Date(now.getTime() - 60 * 1000) }
                ).catch(() => logger.error('[OTP] Could not reset the resend cooldown'));
                throw error;
            }
        } else {
            // MSG91 logs its own failures and never throws; delivery continues in the background.
            void sendSmsViaMsg91(phone, otp);
        }
    }

    return otp;
};

export const verifyOtp = async (phone, otp, options = { consume: true, purpose: 'login' }) => {
    const purpose = options.purpose || 'login';
    const record = await FoodOtp.findOne({ phone, purpose }).select('+otpHash +otp');

    // Demo/QA numbers: the fixed code always works, even if the stored OTP expired or was
    // never requested, so the account can always be signed into.
    if (isTestOtpPhone(phone) && String(otp) === TEST_OTP_CODE) {
        if (record && options.consume !== false) await record.deleteOne();
        return { valid: true };
    }

    if (!record) {
        return { valid: false, reason: 'OTP not found' };
    }

    if (record.expiresAt < new Date()) {
        return { valid: false, reason: 'OTP expired' };
    }

    if (record.attempts >= config.otpMaxAttempts) {
        return { valid: false, reason: 'Max attempts exceeded' };
    }

    record.attempts += 1;
    if (!record.otpHash && record.otp) {
        record.otpHash = hashOtp(phone, record.otp);
        record.otp = undefined;
    }

    const suppliedHash = hashOtp(phone, otp);
    const expectedHash = record.otpHash || (record.otp ? hashOtp(phone, record.otp) : '');
    const matches = expectedHash.length === suppliedHash.length && crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(suppliedHash));
    if (!matches) {
        await record.save();
        return { valid: false, reason: 'Invalid OTP' };
    }

    if (options.consume !== false) {
        await record.deleteOne();
    }
    return { valid: true };
};

