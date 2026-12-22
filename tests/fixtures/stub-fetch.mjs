/* Preloaded with --import into the server under test: replaces global fetch so
 * siteverify, the CRM and Umami are never reached. Every call is appended to
 * STUB_FETCH_LOG as a JSON line. The token picks the siteverify answer, the
 * lead's name picks the CRM's and the STUB_UMAMI_MODE file picks Umami's. */
import { appendFileSync, readFileSync } from 'node:fs';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const UMAMI = 'https://stats.insytech.mx/api/send';
const ok = { success: true, hostname: 'insytech.mx', action: 'contact', 'error-codes': [] };

const ANSWERS = {
    'token-internal-error': { success: false, 'error-codes': ['internal-error'] },
    'token-rejected': { success: false, 'error-codes': ['invalid-input-response'] },
    'token-wrong-hostname': { ...ok, hostname: 'evil.example' },
    'token-wrong-action': { ...ok, action: 'login' },
    'token-truthy-success': { ...ok, success: 'true' },
};

const hang = (signal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

function umami(signal) {
    const mode = readFileSync(process.env.STUB_UMAMI_MODE, 'utf8');
    if (mode === 'fails') return new Response(null, { status: 500 });
    if (mode === 'bot') return Response.json({ beep: 'boop' });
    if (mode === 'not-json') return new Response('<h1>ok</h1>');
    if (mode === 'network-down') throw new TypeError('fetch failed');
    if (mode === 'hang') return hang(signal);
    return Response.json({ cache: 'c', sessionId: 's', visitId: 'v' });
}

globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(init.body);
    const headers = Object.fromEntries(new Headers(init.headers));
    appendFileSync(process.env.STUB_FETCH_LOG, JSON.stringify({ url, method: init.method, headers, body }) + '\n');

    if (url === UMAMI) return umami(init.signal);
    if (url === process.env.CRM_LEAD_URL) return new Response(null, { status: body.name === 'crm-fails' ? 500 : 201 });
    if (url !== SITEVERIFY) throw new Error(`unexpected fetch: ${url}`);

    if (body.response === 'token-network-down') throw new TypeError('fetch failed');
    if (body.response === 'token-not-json') return new Response('<h1>502</h1>', { status: 502 });
    if (body.response === 'token-hang') return hang(init.signal);
    return Response.json(ANSWERS[body.response] ?? ok);
};
