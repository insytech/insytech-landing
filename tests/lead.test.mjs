/**
 * POST /api/lead/ with the CRM configured: the own-domain rule and Turnstile
 * verification. siteverify and the CRM are stubbed inside the server process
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
