/**
 * The contact form's browser script, taken from dist/ and run against a minimal
 * fake DOM: when Turnstile loads, what the mail says with and without a token,
 * and which conversions fire. fetch is a stub: nothing reaches Web3Forms.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

const CLIENT = new URL('../dist/client/', import.meta.url);
const NO_DIST = !existsSync(new URL('index.html', CLIENT)) && 'dist/ is missing: run pnpm build first';
const TURNSTILE_JS = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const MAIL = 'https://api.web3forms.com/submit';
const SUBJECT = 'Nuevo lead desde /contact/ — insytech.mx';
const FIELDS = { name: 'Ana', email: 'ana@example.com', company: 'Acme', phone: '', message: 'Hola', website: '' };

class FakeElement extends EventTarget {
    textContent = '';
    innerHTML = '';
    disabled = false;
    classes = new Set();
    classList = {
        add: (...names) => names.forEach((n) => this.classes.add(n)),
        remove: (...names) => names.forEach((n) => this.classes.delete(n)),
    };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
let runs = 0;

/** Loads a fresh copy of the form script. mail/lead are the stubbed answers. */
async function loadForm({ mail = () => Response.json({ success: true }), lead = () => new Response(null, { status: 204 }) } = {}) {
    const html = readFileSync(new URL('contact/index.html', CLIENT), 'utf8');
    const src = /<script type="module" src="\/(_astro\/FormBase[^"]+)"/.exec(html)?.[1];
    assert.ok(src, 'the contact page does not load the form script as a file');

    const button = Object.assign(new FakeElement(), { textContent: 'Enviar Información' });
    const form = Object.assign(new FakeElement(), { querySelector: () => button, reset: mock.fn() });
    const status = new FakeElement();
    const container = new FakeElement();
    const scripts = [];
    const calls = [];
    const events = [];
    const widget = { options: undefined, container: undefined, resets: [] };

    const document = Object.assign(new EventTarget(), {
        getElementById: (id) => ({ 'contact-form': form, 'contact-status': status, 'contact-turnstile': container })[id] ?? null,
        createElement: () => new FakeElement(),
        head: { append: (el) => scripts.push(el), appendChild: (el) => scripts.push(el) },
    });
    const window = {
        location: { pathname: '/contact/' },
        gtag: (...args) => events.push(['ga4', ...args]),
        umami: { track: (...args) => events.push(['umami', ...args]) },
    };
    Object.assign(globalThis, {
        document,
        window,
        FormData: class { get(key) { return FIELDS[key] ?? null; } },
        fetch: async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) });
            return url === MAIL ? mail() : lead();
        },
    });

    await import(new URL(`${src}?run=${runs++}`, CLIENT).href);
    document.dispatchEvent(new Event('DOMContentLoaded'));

    return {
        button, form, status, container, scripts, events, widget,
        mails: () => calls.filter((c) => c.url === MAIL).map((c) => c.body),
        leads: () => calls.filter((c) => c.url === '/api/lead/').map((c) => c.body),
        focus: () => form.dispatchEvent(new Event('focusin')),
        submit: async () => {
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            await flush();
        },
        /** The Turnstile script arrives and the form renders its widget. */
        scriptLoads: () => {
            window.turnstile = {
                render: (el, options) => {
                    Object.assign(widget, { container: el, options });
                    return 'widget-1';
                },
                reset: (id) => widget.resets.push(id),
            };
            scripts[0].dispatchEvent(new Event('load'));
        },
    };
}

/** The form with a token already issued. */
async function verifiedForm(answers) {
    const page = await loadForm(answers);
    page.focus();
    page.scriptLoads();
    page.widget.options.callback('token-1');
    return page;
}

const LEAD_EVENTS = [
    ['umami', 'lead_submit', { form_location: '/contact/' }],
    ['ga4', 'event', 'generate_lead', { form_location: '/contact/' }],
];
const byName = (events) => events.toSorted((a, b) => b[0].localeCompare(a[0]));

function assertUnverifiedMail(page) {
    assert.equal(page.mails().length, 1);
    const [mail] = page.mails();
    assert.equal(mail.subject, `[Sin verificar] ${SUBJECT}`);
    assert.equal(mail['Verificación anti-spam'], 'Sin verificar');
    assert.match(page.status.textContent, /^¡Gracias!/);
}

describe('contact form', { skip: NO_DIST }, () => {
    const globals = ['document', 'window', 'FormData', 'fetch'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    beforeEach(() => {
        mock.timers.enable({ apis: ['setTimeout'] });
        mock.method(console, 'error', () => {});
    });
    afterEach(() => {
        mock.timers.reset();
        mock.restoreAll();
        for (const [key, descriptor] of globals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });

    test('Turnstile loads once, on the first focus and not before', async () => {
        const page = await loadForm();
        assert.equal(page.scripts.length, 0);
        page.focus();
        page.focus();
        assert.deepEqual(page.scripts.map((s) => s.src), [TURNSTILE_JS]);
    });

    test('the widget is rendered with the production options', async () => {
        const page = await loadForm();
        page.focus();
        page.scriptLoads();
        assert.equal(page.widget.container, page.container);
        const { sitekey, action, appearance, language, theme } = page.widget.options;
        assert.deepEqual(
            { sitekey, action, appearance, language, theme },
            { sitekey: '0x4AAAAAAG7vZojqaAcNIlUh', action: 'contact', appearance: 'interaction-only', language: 'es', theme: 'auto' },
        );
    });

    test('with a token the subject is unchanged and only /api/lead/ gets the token', async () => {
        const page = await verifiedForm();
        await page.submit();
        const [mail] = page.mails();
        assert.equal(mail.subject, SUBJECT);
        assert.equal(mail['Verificación anti-spam'], 'Sí');
        assert.ok(!JSON.stringify(mail).includes('token-1'), 'the token went to Web3Forms');
        assert.deepEqual(page.leads().map((l) => l.turnstileToken), ['token-1']);
        assert.deepEqual(page.widget.resets, ['widget-1']);
        assert.match(page.status.textContent, /^¡Gracias!/);
    });

    test('a second submission does not reuse the token', async () => {
        const page = await verifiedForm();
        await page.submit();
        await page.submit();
        assert.equal(page.mails().length, 1, 'it did not wait for a new token');
        page.widget.options.callback('token-2');
        await flush();
        assert.deepEqual(page.leads().map((l) => l.turnstileToken), ['token-1', 'token-2']);
    });

    test('submitting before the token waits for it', async () => {
        const page = await loadForm();
        await page.submit();
        page.scriptLoads();
        await flush();
        assert.equal(page.mails().length, 0);
        assert.equal(page.button.disabled, true);
        page.widget.options.callback('token-1');
        await flush();
        assert.equal(page.mails()[0].subject, SUBJECT);
        assert.equal(page.button.disabled, false);
    });

    test('no token after 8 s: the mail goes out unverified', async () => {
        const page = await loadForm();
        await page.submit();
        mock.timers.tick(7_900);
        await flush();
        assert.equal(page.mails().length, 0);
        mock.timers.tick(200);
        await flush();
        assertUnverifiedMail(page);
    });

    test('the script fails to load: the mail goes out unverified, without waiting', async () => {
        const page = await loadForm();
        page.focus();
        page.scripts[0].dispatchEvent(new Event('error'));
        await page.submit();
        assertUnverifiedMail(page);
        assert.equal(page.leads()[0].turnstileToken, undefined);
    });

    test('the widget errors: the mail goes out unverified, without waiting', async () => {
        const page = await loadForm();
        await page.submit();
        page.scriptLoads();
        page.widget.options['error-callback']('300010');
        await flush();
        assertUnverifiedMail(page);
    });

    test('an expired token is not sent', async () => {
        const page = await verifiedForm();
        page.widget.options['expired-callback']();
        await page.submit();
        assert.equal(page.mails().length, 0);
        page.widget.options.callback('token-2');
        await flush();
        assert.equal(page.leads()[0].turnstileToken, 'token-2');
    });

    test('an open challenge: nothing is sent, the visitor is told and can retry', async () => {
        const page = await loadForm();
        await page.submit();
        page.scriptLoads();
        page.widget.options['before-interactive-callback']();
        await flush();
        assert.equal(page.mails().length, 0);
        assert.equal(page.leads().length, 0);
        assert.match(page.status.textContent, /verificación/);
        assert.ok(!page.status.classes.has('hidden'));
        assert.equal(page.button.disabled, false);
        assert.equal(page.form.reset.mock.callCount(), 0);

        page.widget.options.callback('token-1');
        page.widget.options['after-interactive-callback']();
        await page.submit();
        assert.equal(page.mails()[0].subject, SUBJECT);
    });

    test('/api/lead/ answers 2xx: each conversion fires once', async () => {
        const page = await verifiedForm();
        await page.submit();
        assert.deepEqual(byName(page.events), LEAD_EVENTS);
    });

    for (const status of [422, 503]) {
        test(`/api/lead/ answers ${status}: no conversion, and the visitor still sees the success message`, async () => {
            const page = await verifiedForm({ lead: () => new Response(null, { status }) });
            await page.submit();
            assert.deepEqual(page.events, []);
            assert.match(page.status.textContent, /^¡Gracias!/);
        });
    }

    test('the mail fails: no /api/lead/ call, no conversion, error message', async () => {
        const page = await verifiedForm({ mail: () => Response.json({ success: false }, { status: 500 }) });
        await page.submit();
        assert.equal(page.leads().length, 0);
        assert.deepEqual(page.events, []);
        assert.match(page.status.textContent, /^No se pudo enviar/);
    });
});
