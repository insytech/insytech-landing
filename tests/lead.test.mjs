/**
 * POST /api/lead/ with the CRM configured: the own-domain rule, Turnstile
 * verification, the ad attribution and the size limits. siteverify and the CRM are stubbed inside the server process
 * (fixtures/stub-fetch.mjs), so nothing here touches the network.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startServer } from './fixtures/start-server.mjs';

const CRM = 'https://crm.test/leads';
const SECRET = 'test-secret-value';
const STUB = new URL('./fixtures/stub-fetch.mjs', import.meta.url).href;
const LEAD = { page: '/contact/', name: 'Ana Prueba', email: 'ana@example.com', company: 'Acme' };

function suite(extraEnv) {
    let dir;
    let log;
    let server;

    before(async () => {
        dir = mkdtempSync(join(tmpdir(), 'lead-test-'));
        log = join(dir, 'fetch.log');
        server = await startServer({
            nodeArgs: ['--import', STUB],
            env: { CRM_LEAD_URL: CRM, CRM_LEAD_KEY: 'test-key', STUB_FETCH_LOG: log, ...extraEnv },
        });
    });
    beforeEach(() => writeFileSync(log, ''));
    after(async () => {
        await server?.stop();
        rmSync(dir, { recursive: true, force: true });
    });

    /** Posts a lead; returns the status, the outgoing calls and the new log lines. */
    return async (fields, label) => {
        const from = server.output().length;
        const res = await fetch(`${server.base}/api/lead/`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...LEAD, ...fields }),
        });
        const logs = () => server.output().slice(from);
        const deadline = Date.now() + 2000;
        while (label && !logs().includes(label)) {
            assert.ok(Date.now() < deadline, `${label} was not logged:\n${logs()}`);
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
        return {
            status: res.status,
            crm: calls.filter((c) => c.url === CRM),
            siteverify: calls.filter((c) => c.url !== CRM),
            logs: logs(),
        };
    };
}

function assertNothingLeaked(logs, token) {
    for (const value of [SECRET, token, LEAD.name, LEAD.email, LEAD.company]) {
        if (value) assert.ok(!logs.includes(value), `the log contains "${value.slice(0, 40)}"`);
    }
}

const OWN_DOMAIN = ['insytech.mx', 'Insytech.mx ', 'https://www.insytech.mx/', 'http://insytech.mx', 'WWW.INSYTECH.MX'];
const NOT_OWN_DOMAIN = ['Insytech', 'insytech.mx.example.com', 'Grupo insytech.mx', 'insytechxmx'];

describe('with TURNSTILE_SECRET_KEY', () => {
    const post = suite({ TURNSTILE_SECRET_KEY: SECRET });

    test('a verified token -> 204 and the CRM is called once, without the token', async () => {
        const { status, crm, siteverify } = await post({ turnstileToken: 'token-ok' });
        assert.equal(status, 204);
        assert.equal(siteverify.length, 1);
        assert.equal(siteverify[0].method, 'POST');
        assert.equal(siteverify[0].body.secret, SECRET);
        assert.equal(siteverify[0].body.response, 'token-ok');
        assert.equal(crm.length, 1);
        assert.deepEqual(crm[0].body, {
            form: 'contacto-contacto', name: LEAD.name, company: LEAD.company, email: LEAD.email, phone: '', message: '',
        });
    });

    test('a verified token still answers 204 when the CRM fails', async () => {
        const { status, crm } = await post({ turnstileToken: 'token-ok', name: 'crm-fails' }, 'CRM_SKIP_REJECTED');
        assert.equal(status, 204);
        assert.equal(crm.length, 1);
    });

    for (const [name, token, verifyCalls] of [
        ['a missing token', undefined, 0],
        ['an empty token', '', 0],
        ['a token that is not a string', { a: 1 }, 0],
        ['a token over 2048 characters', 'x'.repeat(2049), 0],
        ['a token from another hostname', 'token-wrong-hostname', 1],
        ['a rejected token', 'token-rejected', 1],
        ['a token from another action', 'token-wrong-action', 1],
    ]) {
        test(`${name} -> 422, no CRM call`, async () => {
            const { status, crm, siteverify, logs } = await post({ turnstileToken: token }, 'CRM_SKIP_UNVERIFIED');
            assert.equal(status, 422);
            assert.equal(siteverify.length, verifyCalls);
            assert.equal(crm.length, 0);
            assertNothingLeaked(logs, typeof token === 'string' ? token : undefined);
        });
    }

    test('a token of exactly 2048 characters is still verified', async () => {
        const { status, siteverify } = await post({ turnstileToken: 'x'.repeat(2048) });
        assert.equal(status, 204);
        assert.equal(siteverify.length, 1);
    });

    test('the siteverify error codes are logged', async () => {
        const { logs } = await post({ turnstileToken: 'token-rejected' }, 'CRM_SKIP_UNVERIFIED');
        assert.match(logs, /CRM_SKIP_UNVERIFIED.*invalid-input-response/);
    });

    for (const token of ['token-network-down', 'token-not-json', 'token-truthy-success', 'token-internal-error', 'token-hang']) {
        test(`siteverify unavailable (${token}) -> 503, no CRM call`, async () => {
            const { status, crm, siteverify, logs } = await post({ turnstileToken: token }, 'CRM_SKIP_VERIFY_UNAVAILABLE');
            assert.equal(status, 503);
            assert.equal(siteverify.length, 1);
            assert.equal(crm.length, 0);
            assertNothingLeaked(logs, token);
        });
    }

    test('the honeypot -> 204 with no verification and no CRM call', async () => {
        const { status, crm, siteverify } = await post({ website: 'x', company: 'insytech.mx', turnstileToken: 'token-ok' });
        assert.equal(status, 204);
        assert.equal(siteverify.length, 0);
        assert.equal(crm.length, 0);
    });

    for (const company of OWN_DOMAIN) {
        test(`company "${company}" -> 422, no verification, no CRM call`, async () => {
            const { status, crm, siteverify, logs } = await post({ company, turnstileToken: 'token-ok' }, 'CRM_SKIP_OWN_DOMAIN');
            assert.equal(status, 422);
            assert.equal(siteverify.length, 0);
            assert.equal(crm.length, 0);
            assertNothingLeaked(logs, 'token-ok');
        });
    }

    for (const company of NOT_OWN_DOMAIN) {
        test(`company "${company}" goes on to the CRM`, async () => {
            const { status, crm, siteverify } = await post({ company, turnstileToken: 'token-ok' });
            assert.equal(status, 204);
            assert.equal(siteverify.length, 1);
            assert.equal(crm.length, 1);
            assert.equal(crm[0].body.company, company);
        });
    }
});

describe('without TURNSTILE_SECRET_KEY', () => {
    const post = suite({});

    test('the lead is forwarded unverified and TURNSTILE_UNCONFIGURED is logged', async () => {
        const { status, crm, siteverify, logs } = await post({}, 'TURNSTILE_UNCONFIGURED');
        assert.equal(status, 204);
        assert.equal(siteverify.length, 0);
        assert.equal(crm.length, 1);
        assertNothingLeaked(logs);
    });

    test('our own domain as company -> 422, no CRM call', async () => {
        const { status, crm } = await post({ company: 'insytech.mx' }, 'CRM_SKIP_OWN_DOMAIN');
        assert.equal(status, 422);
        assert.equal(crm.length, 0);
    });
});

describe('attribution', () => {
    const post = suite({ TURNSTILE_SECRET_KEY: SECRET });
    const send = (attribution, label, fields) => post({ turnstileToken: 'token-ok', attribution, ...fields }, label);
    const FULL = {
        gclid: 'Cj0K-_aB', gbraid: 'gb1', wbraid: 'wb1',
        utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'plc', utm_term: 'plc mty', utm_content: 'ad1',
        landing_page: '/control/', clicked_at: '2027-01-02T10:00:00.000Z',
    };
    const TODAY = { form: 'contacto-contacto', name: LEAD.name, company: LEAD.company, email: LEAD.email, phone: '', message: '' };

    test('the known keys reach the CRM and the unknown ones do not', async () => {
        const { status, crm } = await send({ ...FULL, email: 'x@y.mx', __proto__x: 1, nested: { gclid: 'z' } });
        assert.equal(status, 204);
        assert.deepEqual(crm[0].body, { ...TODAY, attribution: FULL });
    });

    test('an invalid value is dropped alone and utm values are cleaned', async () => {
        const { status, crm } = await send({
            gclid: 'a b', gbraid: 'x'.repeat(513), wbraid: 'ok', utm_source: ' goo\ngle ', utm_term: 'x'.repeat(201),
            utm_medium: 5, landing_page: 'https://evil.example/', clicked_at: 'ayer',
        });
        assert.equal(status, 204);
        assert.deepEqual(crm[0].body.attribution, { wbraid: 'ok', utm_source: 'google', utm_term: 'x'.repeat(200) });
    });

    for (const [name, value] of [
        ['missing', undefined], ['null', null], ['a string', 'gclid=abc'], ['a number', 5], ['an array', [FULL]], ['empty', {}],
        ['without a click ID or utm', { landing_page: '/', clicked_at: FULL.clicked_at }],
    ]) {
        test(`attribution ${name}: the CRM body is exactly today's`, async () => {
            const { status, crm } = await send(value);
            assert.equal(status, 204);
            assert.deepEqual(crm[0].body, TODAY);
        });
    }

    test('it is never logged, even when the CRM fails', async () => {
        const { logs } = await send(FULL, 'CRM_SKIP_REJECTED', { name: 'crm-fails' });
        for (const value of [FULL.gclid, FULL.utm_term, FULL.clicked_at]) assert.ok(!logs.includes(value), value);
    });
});

describe('size limits', () => {
    const post = suite({});
    const LIMIT = 20 * 1024;
    const emptyBody = JSON.stringify({ ...LEAD, message: '' }).length;

    test('a body of exactly 20 KB is accepted, with the message cut at 5000', async () => {
        const { status, crm } = await post({ message: 'x'.repeat(LIMIT - emptyBody) });
        assert.equal(status, 204);
        assert.equal(crm[0].body.message.length, 5000);
    });

    test('one character more -> 413', async () => {
        const { status, crm } = await post({ message: 'x'.repeat(LIMIT - emptyBody + 1) });
        assert.equal(status, 413);
        assert.equal(crm.length, 0);
    });

    const longestEmail = `${'x'.repeat(308)}@example.com`;

    test('an email of 320 characters goes on whole', async () => {
        const { crm } = await post({ email: longestEmail });
        assert.equal(crm[0].body.email, longestEmail);
    });

    test('an email of 321 characters is skipped, not cut', async () => {
        const { status, crm } = await post({ email: `x${longestEmail}` }, 'CRM_SKIP_OVERSIZED_EMAIL');
        assert.equal(status, 204);
        assert.equal(crm.length, 0);
    });
});
