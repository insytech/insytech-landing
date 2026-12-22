/**
 * POST /api/consent/: counts «Aceptar» and «Rechazar» in Umami without passing on
 * anything about the visitor. Umami is stubbed inside the server process
 * (fixtures/stub-fetch.mjs), so nothing here touches the network.
 *
 * The website ID is inlined at build time, so the tests follow the one in dist/:
 * a build with it checks what is sent, a build without it checks nothing is.
 * The banner's side is in umami.test.mjs.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startServer } from './fixtures/start-server.mjs';

const STUB = new URL('./fixtures/stub-fetch.mjs', import.meta.url).href;
const INDEX = new URL('../dist/client/index.html', import.meta.url);
const WEBSITE_ID = existsSync(INDEX) ? /\sdata-website-id="([^"]+)"/.exec(readFileSync(INDEX, 'utf8'))?.[1] : undefined;
const VISITOR = {
    'x-forwarded-for': '203.0.113.7',
    'x-real-ip': '203.0.113.7',
    'user-agent': 'VisitorBrowser/9.9',
    'accept-language': 'xx-VISITOR',
    referer: 'https://insytech.mx/visitor-page/',
    cookie: 'visitor_cookie=abc',
};
// Production shape: Traefik ends TLS and forwards the public host, which is the
// only one Astro trusts (allowedDomains); the browser sends the https Origin.
const SAME_ORIGIN = { origin: 'https://insytech.mx', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'insytech.mx' };
const LEAKS = ['203.0.113.7', 'VisitorBrowser', 'xx-VISITOR', 'visitor-page', 'visitor_cookie', 'extra-value'];

describe('POST /api/consent/', () => {
    let dir;
    let log;
    let mode;
    let server;

    before(async () => {
        dir = mkdtempSync(join(tmpdir(), 'consent-test-'));
        log = join(dir, 'fetch.log');
        mode = join(dir, 'umami-mode');
        server = await startServer({
            nodeArgs: ['--import', STUB],
            env: { STUB_FETCH_LOG: log, STUB_UMAMI_MODE: mode },
        });
    });
    beforeEach(() => {
        writeFileSync(log, '');
        writeFileSync(mode, '');
    });
    after(async () => {
        await server?.stop();
        rmSync(dir, { recursive: true, force: true });
    });

    /** Posts a body; returns the status, the outgoing calls and the new log lines. */
    async function post(body, headers = {}) {
        const from = server.output().length;
        const res = await fetch(`${server.base}/api/consent/`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        });
        // The log line travels through the child's stderr pipe.
        await new Promise((resolve) => setTimeout(resolve, 100));
        const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
        return { status: res.status, calls, logs: server.output().slice(from) };
    }

    for (const [name, body, headers, status] of [
        ['a foreign Origin', { decision: 'accepted' }, { origin: 'https://evil.example' }, 403],
        ['an opaque Origin', { decision: 'accepted' }, { origin: 'null' }, 403],
        ['a body of 257 characters', JSON.stringify({ decision: 'accepted' }).padEnd(257), {}, 413],
        ['invalid JSON', 'not json', {}, 400],
        ['an unknown decision', { decision: 'maybe' }, {}, 400],
        ['a decision that is not a string', { decision: ['accepted'] }, {}, 400],
        ['no decision', {}, {}, 400],
        ['a null body', 'null', {}, 400],
    ]) {
        test(`${name} -> ${status}, nothing sent or logged`, async () => {
            const result = await post(body, headers);
            assert.deepEqual(result, { status, calls: [], logs: '' });
        });
    }

    if (!WEBSITE_ID) {
        test('without a website ID -> 204, nothing sent or logged', async () => {
            for (const decision of ['accepted', 'rejected']) {
                assert.deepEqual(await post({ decision }), { status: 204, calls: [], logs: '' });
            }
        });
        return;
    }

    for (const [decision, name] of [['accepted', 'consent_accept'], ['rejected', 'consent_reject']]) {
        test(`${decision} -> 204 and one ${name}, with nothing from the visitor`, async () => {
            const { status, calls, logs } = await post(
                { decision, url: '/extra-value/', name: 'extra-value', language: 'extra-value' },
                { ...VISITOR, ...SAME_ORIGIN },
            );
            assert.equal(status, 204);
            assert.equal(logs, '');
            assert.equal(calls.length, 1);
            const [{ headers, ...call }] = calls;
            assert.deepEqual(call, {
                url: 'https://stats.insytech.mx/api/send',
                method: 'POST',
                body: { type: 'event', payload: { website: WEBSITE_ID, hostname: 'insytech.mx', url: '/', name } },
            });
            assert.deepEqual(Object.keys(headers).sort(), ['content-type', 'user-agent']);
            assert.equal(headers['content-type'], 'application/json');
            assert.match(headers['user-agent'], /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\) .* Chrome\/[\d.]+ Safari\/[\d.]+$/);
        });
    }

    test('a body of exactly 256 characters is accepted', async () => {
        const { status, calls } = await post(JSON.stringify({ decision: 'accepted' }).padEnd(256));
        assert.equal(status, 204);
        assert.equal(calls.length, 1);
    });

    for (const [name, answer, detail] of [
        ['answers 500', 'fails', '500'],
        ['drops it as a bot (beep/boop)', 'bot', '200'],
        ['does not answer JSON', 'not-json', 'SyntaxError'],
        ['is unreachable', 'network-down', 'TypeError'],
        ['times out', 'hang', 'TimeoutError'],
    ]) {
        test(`Umami ${name} -> 204, one attempt and one CONSENT_COUNT_FAILED line`, async () => {
            writeFileSync(mode, answer);
            const { status, calls, logs } = await post({ decision: 'rejected', extra: 'extra-value' }, VISITOR);
            assert.equal(status, 204);
            assert.equal(calls.length, 1);
            assert.equal(logs, `[consent] CONSENT_COUNT_FAILED: ${detail}\n`);
            for (const value of LEAKS) assert.ok(!logs.includes(value), value);
        });
    }
});
