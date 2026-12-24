import crypto from 'crypto';
import sharp from 'sharp';
import jsQR from 'jsqr';
import QRCode from 'qrcode';

let Razorpay;
try {
    const mod = await import('razorpay');
    Razorpay = mod.default;
} catch {
    Razorpay = null;
}

import { config } from '../../../../config/env.js';
import { FoodBusinessSettings } from '../../admin/models/businessSettings.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';

const KEY_ID = config.razorpayKeyId || process.env.RAZORPAY_KEY_ID || '';
const KEY_SECRET = config.razorpayKeySecret || process.env.RAZORPAY_KEY_SECRET || '';

// Admin switch (Toggle Management -> "Disable Razorpay"): when on, no new Razorpay payment can be
// started anywhere on the platform. Payments already in progress can still be verified/refunded.
let razorpayDisabledCache = { value: false, at: 0 };
const RAZORPAY_SETTING_TTL_MS = 10 * 1000;

export function clearRazorpayDisabledCache() {
    razorpayDisabledCache = { value: false, at: 0 };
}

export async function isRazorpayDisabledByAdmin() {
    const now = Date.now();
    if (now - razorpayDisabledCache.at < RAZORPAY_SETTING_TTL_MS) return razorpayDisabledCache.value;
    try {
        const settings = await FoodBusinessSettings.findOne().select('razorpayDisabled').lean();
        razorpayDisabledCache = { value: settings?.razorpayDisabled === true, at: now };
    } catch {
        // If settings can't be read, don't block payments.
        razorpayDisabledCache = { value: false, at: now };
    }
    return razorpayDisabledCache.value;
}

export async function assertRazorpayEnabled() {
    if (await isRazorpayDisabledByAdmin()) {
        throw new ValidationError('Online payment is currently unavailable. Please choose another payment method.');
    }
}

export function isRazorpayConfigured() {
    return Boolean(KEY_ID && KEY_SECRET && Razorpay);
}

export function getRazorpayKeyId() {
    return KEY_ID;
}

export function getRazorpayInstance() {
    if (!isRazorpayConfigured()) return null;
    return new Razorpay({ key_id: KEY_ID, key_secret: KEY_SECRET });
}

export function createRazorpayOrder(amountPaise, currency = 'INR', receipt = '') {
    const instance = getRazorpayInstance();
    if (!instance) return Promise.reject(new Error('Razorpay not configured'));
    return instance.orders.create({
        amount: Math.round(amountPaise),
        currency,
        receipt: receipt || undefined
    });
}

export function createPaymentLink({ amountPaise, currency = 'INR', description, orderId, customerName, customerEmail, customerPhone }) {
    const instance = getRazorpayInstance();
    if (!instance) return Promise.reject(new Error('Razorpay not configured'));
    return instance.paymentLink.create({
        amount: Math.round(amountPaise),
        currency,
        description: description || `Order ${orderId}`,
        customer: {
            name: customerName || 'Customer',
            email: customerEmail || 'customer@example.com',
            contact: customerPhone ? String(customerPhone).replace(/\D/g, '').slice(-10) : '9999999999'
        }
    });
}

/**
 * Create a single-use fixed-amount UPI QR code via Razorpay QR Codes API.
 * Scanning this QR opens the customer's UPI app directly instead of an external web page.
 */
export function createRazorpayQrCode({ amountPaise, name, description, orderId, closeBy }) {
    const instance = getRazorpayInstance();
    if (!instance) return Promise.reject(new Error('Razorpay not configured'));
    const payload = {
        type: 'upi_qr',
        name: String(name || `Order ${orderId}`).slice(0, 100),
        usage: 'single_use',
        fixed_amount: true,
        payment_amount: Math.round(amountPaise),
        description: String(description || `Order ${orderId}`).slice(0, 255),
        notes: {
            orderId: String(orderId || '')
        }
    };
    if (closeBy) {
        payload.close_by = closeBy;
    }
    return instance.qrCode.create(payload);
}

/**
 * Download Razorpay's branded QR poster image, decode the underlying UPI QR payload,
 * and re-render a clean square QR-only PNG data URL (without Razorpay poster text/logos).
 * Returns null on failure so callers can fall back to the original imageUrl.
 * @param {string} imageUrl
 * @returns {Promise<{ qrDataUrl: string, qrPayload: string } | null>}
 */
export async function extractCleanQrFromUrl(imageUrl) {
    if (!imageUrl || typeof imageUrl !== 'string') return null;
    try {
        const res = await fetch(imageUrl, {
            redirect: 'follow',
            headers: {
                Accept: 'image/png,image/*;q=0.9,*/*;q=0.8',
                'User-Agent': 'Mozilla/5.0',
            },
            signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return null;

        const arrayBuf = await res.arrayBuffer();
        const inputBuffer = Buffer.from(arrayBuf);
        if (!inputBuffer.length) return null;

        const decodeBuffer = async (sharpPipeline) => {
            const { data, info } = await sharpPipeline
                .ensureAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true });
            return jsQR(
                new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
                info.width,
                info.height,
                { inversionAttempts: 'attemptBoth' },
            );
        };

        let decoded = await decodeBuffer(sharp(inputBuffer));
        if (!decoded?.data) {
            decoded = await decodeBuffer(sharp(inputBuffer).grayscale().normalise());
        }
        if (!decoded?.data) return null;

        const qrDataUrl = await QRCode.toDataURL(decoded.data, {
            width: 400,
            margin: 2,
            errorCorrectionLevel: 'M',
            color: {
                dark: '#000000',
                light: '#ffffff',
            },
        });

        return { qrDataUrl, qrPayload: decoded.data };
    } catch (err) {
        console.warn('[Razorpay QR] Clean QR extraction failed, falling back to original imageUrl:', err?.message || err);
        return null;
    }
}

/**
 * Fetch a Razorpay QR code by ID.
 * @param {string} qrId
 */
export async function fetchRazorpayQrCode(qrId) {
    const instance = getRazorpayInstance();
    if (!instance) throw new Error('Razorpay not configured');
    if (!qrId) throw new Error('qrId is required');
    return instance.qrCode.fetch(String(qrId));
}

/**
 * Fetch all payments received on a Razorpay QR code.
 * @param {string} qrId
 */
export async function fetchRazorpayQrPayments(qrId) {
    const instance = getRazorpayInstance();
    if (!instance) throw new Error('Razorpay not configured');
    if (!qrId) throw new Error('qrId is required');
    return instance.qrCode.fetchAllPayments(String(qrId), { count: 10 });
}

export function verifyPaymentSignature(orderId, paymentId, signature) {
    if (!KEY_SECRET) return false;
    const body = `${orderId}|${paymentId}`;
    const expected = crypto.createHmac('sha256', KEY_SECRET).update(body).digest('hex');
    return expected === signature;
}

/**
 * Fetch Razorpay payment (server-side) for additional validation (amount/status/order match).
 * @param {string} paymentId
 */
export async function fetchRazorpayPayment(paymentId) {
    const instance = getRazorpayInstance();
    if (!instance) throw new Error('Razorpay not configured');
    if (!paymentId) throw new Error('paymentId is required');
    return instance.payments.fetch(String(paymentId));
}

/**
 * Fetch Razorpay payment-link to check status (used for Razorpay QR auto verification).
 * @param {string} paymentLinkId
 */
export async function fetchRazorpayPaymentLink(paymentLinkId) {
    const instance = getRazorpayInstance();
    if (!instance) throw new Error('Razorpay not configured');
    if (!paymentLinkId) throw new Error('paymentLinkId is required');
    return instance.paymentLink.fetch(String(paymentLinkId));
}

/**
 * ✅ NEW: Initiate a refund for a successful payment.
 * NON-BREAKING Extension for automated cancellation refunds.
 * @param {string} paymentId - Original Razorpay payment_id (captured)
 * @param {number} amount - Amount to refund (in major unit, e.g., INR 123.45)
 */
export async function initiateRazorpayRefund(paymentId, amount) {
    if (!isRazorpayConfigured()) {
        throw new Error('Razorpay is not configured on this server');
    }
    const instance = getRazorpayInstance();
    try {
        const refund = await instance.payments.refund(paymentId, {
            amount: Math.round(Number(amount) * 100), // convert to paise
            notes: {
                reason: 'Order cancelled by system flow',
                at: new Date().toISOString()
            }
        });
        return {
            success: true,
            refundId: refund.id,
            status: refund.status || 'processed',
            raw: refund
        };
    } catch (err) {
        // Log locally but pass the error to the service to handle status update
        console.error(`Razorpay Refund API Failure [PaymentId: ${paymentId}]:`, err?.message || err);
        return {
            success: false,
            error: err?.message || 'Razorpay refund API error',
            status: 'failed'
        };
    }
}
