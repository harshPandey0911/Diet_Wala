import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config/env.js';
import { FoodOtp } from '../src/core/otp/otp.model.js';
import { createOrUpdateOtp } from '../src/core/otp/otp.service.js';

// No database and no real SMS: the model methods and fetch are replaced below.
const realFetch = globalThis.fetch;
const PHONE = '9123456789';
let calls;
let cooldownResets;

const reply = (body, status = 200) => async (url, options) => {
    calls.push({ url: String(url), options, body: JSON.parse(options.body) });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
};

beforeEach(() => {
    calls = [];
    cooldownResets = [];
    delete process.env.SMS_INDIA_HUB_URL;
    Object.assign(config, {
        nodeEnv: 'production',
        useDefaultOtp: false,
        jwtAccessSecret: 'test-secret',
        smsProvider: 'smsindiahub',
        smsIndiaHubApiKey: 'test-key',
        smsIndiaHubSenderId: 'TESTID',
        smsIndiaHubTemplateId: 'test-template',
        smsIndiaHubOtpText: 'Your OTP is {otp}',
    });
    FoodOtp.findOne = () => ({ select: async () => null });
    FoodOtp.create = async () => ({});
    FoodOtp.updateOne = async (...args) => { cooldownResets.push(args); };
    globalThis.fetch = reply({ ErrorCode: '000', JobId: '1' });
});

afterEach(() => { globalThis.fetch = realFetch; });

test('without SMS_INDIA_HUB_URL the request goes straight to SMSIndiaHub', async () => {
    const otp = await createOrUpdateOtp(PHONE);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://cloud.smsindiahub.in/api/mt/SendSMS');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].body.Messages[0].Text, `Your OTP is ${otp}`);
    assert.equal(cooldownResets.length, 0);
});

test('with SMS_INDIA_HUB_URL the request goes to the relay on the same path', async () => {
    process.env.SMS_INDIA_HUB_URL = ' https://sms-relay.example.workers.dev/ ';
    await createOrUpdateOtp(PHONE);
    assert.equal(calls[0].url, 'https://sms-relay.example.workers.dev/api/mt/SendSMS');
});

test('the number is always 91 plus the last 10 digits', async () => {
    for (const phone of ['9123456789', '+919123456789', '919123456789']) {
        await createOrUpdateOtp(phone);
    }
    assert.deepEqual(calls.map((c) => c.body.Messages[0].Number), Array(3).fill('919123456789'));
});

const failures = {
    'another error code': reply({ ErrorCode: '021', ErrorMessage: 'no balance' }),
    'plain text Failed#': reply('Failed#Parameter Missing'),
    'HTTP 403 from the relay': reply('Forbidden: 203.0.113.10', 403),
    'an accepted body with a bad HTTP status': reply({ ErrorCode: '000' }, 502),
    'a timeout': async () => {
        calls.push({});
        throw new DOMException('timed out', 'TimeoutError');
    },
};
for (const [name, fakeFetch] of Object.entries(failures)) {
    test(`${name} is an error for the app, is not retried, and lifts the cooldown`, async () => {
        globalThis.fetch = fakeFetch;
        await assert.rejects(createOrUpdateOtp(PHONE), (error) => {
            assert.equal(error.statusCode, 503);
            assert.equal(error.message, 'We could not send the OTP. Please try again.');
            return true;
        });
        assert.equal(calls.length, 1);
        assert.equal(cooldownResets.length, 1);
    });
}

test('a missing setting is an error and nothing is sent', async () => {
    config.smsIndiaHubApiKey = '';
    await assert.rejects(createOrUpdateOtp(PHONE), { name: 'SmsDeliveryError' });
    assert.equal(calls.length, 0);
});
