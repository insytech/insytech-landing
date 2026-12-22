/* Preloaded with --import into the server under test: replaces global fetch so
 * siteverify and the CRM are never reached. Every call is appended to
 * STUB_FETCH_LOG as a JSON line. The token picks the siteverify answer and the
 * lead's name picks the CRM's. */
import { appendFileSync } from 'node:fs';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ok = { success: true, hostname: 'insytech.mx', action: 'contact', 'error-codes': [] };

const ANSWERS = {
    'token-internal-error': { success: false, 'error-codes': ['internal-error'] },
    'token-rejected': { success: false, 'error-codes': ['invalid-input-response'] },
    'token-wrong-hostname': { ...ok, hostname: 'evil.example' },
    'token-wrong-action': { ...ok, action: 'login' },
    'token-truthy-success': { ...ok, success: 'true' },
};

globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(init.body);
    appendFileSync(process.env.STUB_FETCH_LOG, JSON.stringify({ url, method: init.method, body }) + '\n');

    if (url === process.env.CRM_LEAD_URL) return new Response(null, { status: body.name === 'crm-fails' ? 500 : 201 });
    if (url !== SITEVERIFY) throw new Error(`unexpected fetch: ${url}`);

    if (body.response === 'token-network-down') throw new TypeError('fetch failed');
    if (body.response === 'token-not-json') return new Response('<h1>502</h1>', { status: 502 });
    if (body.response === 'token-hang') {
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
    }
    return Response.json(ANSWERS[body.response] ?? ok);
};
