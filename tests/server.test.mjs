/**
 * Starts server/server.mjs against the built dist/ and checks the production
 * routing over HTTP: legacy 301s, the trailing-slash 308, /_astro caching, the
 * 404 page, the security headers and the one on-demand route (/api/lead/).
 *
 * Run: pnpm build && pnpm test:server
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inlineScriptHashes } from '../server/routing.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLIENT = new URL('../dist/client/', import.meta.url);
const ENTRY = new URL('../dist/server/entry.mjs', import.meta.url);

const SECURITY_HEADERS = {
    'strict-transport-security': 'max-age=63072000',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
};

const freePort = () =>
    new Promise((resolve, reject) => {
        const probe = createServer().once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });

let child;
let base;
let output = '';

before(async () => {
    assert.ok(existsSync(ENTRY), 'dist/server/entry.mjs is missing: run `pnpm build` first');

    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1' };
    // Never reach a real CRM from a test: lead.ts documents that without both
    // vars it logs CRM_SKIP_UNCONFIGURED and still answers 204.
    delete env.CRM_LEAD_URL;
    delete env.CRM_LEAD_KEY;
    child = spawn(process.execPath, ['server/server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));

    const deadline = Date.now() + 10_000;
    while (true) {
        assert.equal(child.exitCode, null, `server/server.mjs exited early:\n${output}`);
        try {
            await fetch(`${base}/robots.txt`);
            return;
        } catch {
            assert.ok(Date.now() < deadline, `server/server.mjs did not start within 10s:\n${output}`);
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }
});

after(async () => {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
});

const get = (path, init = {}) => fetch(`${base}${path}`, { redirect: 'manual', ...init });

function assertSecurityHeaders(res, label) {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        assert.equal(res.headers.get(name), value, `${label}: ${name}`);
    }
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'none'/, `${label}: CSP frame-ancestors`);
    assert.match(csp, /script-src [^;]*https:\/\/www\.googletagmanager\.com/, `${label}: CSP allows gtag.js`);
    assert.match(csp, /script-src [^;]*https:\/\/stats\.insytech\.mx(?=[ ;]|$)/, `${label}: CSP allows the Umami tracker`);
    assert.match(csp, /connect-src [^;]*https:\/\/stats\.insytech\.mx(?=[ ;]|$)/, `${label}: CSP allows the Umami beacon`);
    assert.match(res.headers.get('permissions-policy') ?? '', /camera=\(\).*microphone=\(\).*geolocation=\(\)/, `${label}: Permissions-Policy`);
}

describe('legacy redirects (301, case-sensitive, one hop)', () => {
    for (const [from, to] of [
        ['/automatizacion', '/control/'],
        ['/automatizacion/', '/control/'],
        ['/contacto', '/contact/'],
        ['/contacto/', '/contact/'],
        ['/Contact', '/contact/'],
        ['/Contact/', '/contact/'],
        ['/Privacy', '/privacy/'],
        ['/Privacy/', '/privacy/'],
    ]) {
        test(`${from} -> 301 ${to}`, async () => {
            const res = await get(from);
            assert.equal(res.status, 301);
            assert.equal(res.headers.get('location'), to);
            assertSecurityHeaders(res, from);
        });
    }

    for (const path of ['/contact/', '/privacy/', '/control/']) {
        test(`${path} is the page itself (200, no loop)`, async () => {
            const res = await get(path);
            assert.equal(res.status, 200);
            assert.match(res.headers.get('content-type') ?? '', /^text\/html/);
        });
    }

    test('a different casing is not a legacy route', async () => {
        const res = await get('/CONTACT/');
        assert.equal(res.status, 404);
    });
});

describe('trailing slash (308)', () => {
    test('/software -> 308 /software/', async () => {
        const res = await get('/software');
        assert.equal(res.status, 308);
        assert.equal(res.headers.get('location'), '/software/');
        assertSecurityHeaders(res, '/software');
    });

    test('lowercase /contact gets the 308, not a legacy 301', async () => {
        const res = await get('/contact');
        assert.equal(res.status, 308);
        assert.equal(res.headers.get('location'), '/contact/');
    });

    test('the query string survives the 308', async () => {
        const res = await get('/blog/sistema-mes-monterrey?utm_source=x&a=1');
        assert.equal(res.status, 308);
        assert.equal(res.headers.get('location'), '/blog/sistema-mes-monterrey/?utm_source=x&a=1');
    });

    test('/software/ -> 200 with security headers', async () => {
        const res = await get('/software/');
        assert.equal(res.status, 200);
        assertSecurityHeaders(res, '/software/');
    });

    test('a file path keeps no slash: /robots.txt -> 200', async () => {
        const res = await get('/robots.txt');
        assert.equal(res.status, 200);
    });
});

describe('static assets', () => {
    test('/_astro/* is immutable for a year', async () => {
        const asset = readdirSync(new URL('_astro/', CLIENT)).find((f) => f.endsWith('.js'));
        assert.ok(asset, 'dist/client/_astro has no .js file');
        const res = await get(`/_astro/${asset}`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assertSecurityHeaders(res, `/_astro/${asset}`);
    });
});

describe('404', () => {
    test('/nope/ -> 404 with the built 404 page', async () => {
        const res = await get('/nope/');
        assert.equal(res.status, 404);
        assert.equal(await res.text(), readFileSync(new URL('404.html', CLIENT), 'utf8'));
        assertSecurityHeaders(res, '/nope/');
    });
});

describe('CSP', () => {
    test('every inline script of the home page is allowed by hash', async () => {
        const res = await get('/');
        assert.equal(res.status, 200);
        const scriptSrc = (res.headers.get('content-security-policy') ?? '').match(/script-src ([^;]*)/)?.[1] ?? '';
        const hashes = inlineScriptHashes([await res.text()]);
        assert.ok(hashes.length > 0, 'the home page has no inline scripts to check');
        for (const hash of hashes) assert.ok(scriptSrc.includes(hash), `script-src misses ${hash}`);
        assert.doesNotMatch(scriptSrc, /'unsafe-inline'|'unsafe-eval'/);
    });
});

describe('POST /api/lead/', () => {
    test('invalid JSON -> 400', async () => {
        const res = await get('/api/lead/', { method: 'POST', body: 'not json', headers: { 'content-type': 'application/json' } });
        assert.equal(res.status, 400);
        assertSecurityHeaders(res, 'POST /api/lead/');
    });

    test('a foreign Origin -> 403', async () => {
        const res = await get('/api/lead/', { method: 'POST', body: '{}', headers: { origin: 'https://evil.example' } });
        assert.equal(res.status, 403);
    });

    test('valid body without CRM config -> 204 and CRM_SKIP_UNCONFIGURED', async () => {
        const res = await get('/api/lead/', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ page: '/contact/', name: 'Test', email: 'test@example.com' }),
        });
        assert.equal(res.status, 204);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.match(output, /CRM_SKIP_UNCONFIGURED/);
    });

    // Production shape: Traefik terminates TLS and forwards plain HTTP with the
    // public Host; the browser sends the https apex as Origin.
    test('same-origin lead behind the TLS proxy -> 204', async () => {
        // fetch() cannot set Host, so this goes through node:http.
        const body = JSON.stringify({ page: '/contact/', name: 'Test', email: 'test@example.com' });
        const status = await new Promise((resolve, reject) => {
            const req = request(`${base}/api/lead/`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(body),
                    host: 'insytech.mx',
                    origin: 'https://insytech.mx',
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'insytech.mx',
                },
            }, (res) => { res.resume(); resolve(res.statusCode); });
            req.on('error', reject);
            req.end(body);
        });
        assert.equal(status, 204);
    });

    test('a spoofed X-Forwarded-Host cannot make a foreign Origin same-origin -> 403', async () => {
        const body = JSON.stringify({ page: '/contact/', name: 'Test', email: 'test@example.com' });
        const status = await new Promise((resolve, reject) => {
            const req = request(`${base}/api/lead/`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(body),
                    host: 'insytech.mx',
                    origin: 'https://evil.example',
                    'x-forwarded-proto': 'https',
                    'x-forwarded-host': 'evil.example',
                },
            }, (res) => { res.resume(); resolve(res.statusCode); });
            req.on('error', reject);
            req.end(body);
        });
        assert.equal(status, 403);
    });

    test('POST /api/lead (no slash) -> 308, which keeps the method', async () => {
        const res = await get('/api/lead', { method: 'POST', body: '{}' });
        assert.equal(res.status, 308);
        assert.equal(res.headers.get('location'), '/api/lead/');
    });
});

describe('rendered copy', () => {
    // Astro 7.5 keeps text-node whitespace that 7.2 dropped, so a period on its
    // own line after </a> shows up as "aviso de privacidad ." to visitors.
    test('no punctuation is split from a preceding inline element', () => {
        const pages = readdirSync(CLIENT, { recursive: true }).filter((f) => String(f).endsWith('.html'));
        for (const page of pages) {
            const html = readFileSync(new URL(String(page), CLIENT), 'utf8');
            assert.doesNotMatch(html, /<\/(a|strong|em|span|b|code)>\s*\n\s+[.,;:)!?]/, String(page));
        }
    });
});
