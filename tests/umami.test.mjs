/**
 * Umami (stats.insytech.mx) on the landing: the CSP allows exactly its host, the
 * built pages carry the tracker only when PUBLIC_UMAMI_WEBSITE_ID was set at
 * build time, and the conversion events are wired where the spec says.
 *
 * The tracker check reads dist/, so it follows whatever `pnpm build` saw:
 *   - PUBLIC_UMAMI_WEBSITE_ID set when running the tests: every page must carry
 *     exactly one tracker with that id.
 *   - not set: dist must be uniform, either no page has the tracker (a build
 *     without the id) or every page has exactly one with the same id (a build
 *     that took it from the environment or .env).
 * The rejection block runs the built inline scripts and the cookie banner against
 * a stub of the tracker, so it needs a build with the id and is skipped without it.
 * To prove both cases: `pnpm build && pnpm test`, then
 * `PUBLIC_UMAMI_WEBSITE_ID=<uuid> pnpm build && PUBLIC_UMAMI_WEBSITE_ID=<uuid> pnpm test`.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { securityHeaders } from '../server/routing.mjs';

const CLIENT = new URL('../dist/client/', import.meta.url);
const UMAMI = 'https://stats.insytech.mx';
const TRACKER = /<script\b[^>]*\bsrc="https:\/\/stats\.insytech\.mx\/insights\.js"[^>]*>/g;
const NO_DIST = !existsSync(new URL('index.html', CLIENT)) && 'dist/ is missing: run pnpm build first';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const page = (path) => readFileSync(new URL(`${path.replace(/^\//, '')}index.html`, CLIENT), 'utf8');
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

describe('CSP for Umami', () => {
    const csp = securityHeaders({ scriptHashes: [], handlerHashes: [] })['Content-Security-Policy'];
    const directives = Object.fromEntries(
        csp.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]),
    );

    test('script-src and connect-src allow https://stats.insytech.mx', () => {
        assert.ok(directives['script-src'].includes(UMAMI), 'script-src misses Umami');
        assert.ok(directives['connect-src'].includes(UMAMI), 'connect-src misses Umami');
    });

    test('no other directive names it, and nothing broader is allowed', () => {
        for (const [name, sources] of Object.entries(directives)) {
            if (name === 'script-src' || name === 'connect-src') continue;
            assert.ok(!sources.some((s) => s.includes('stats.insytech.mx')), `${name} names stats.insytech.mx`);
        }
        assert.doesNotMatch(csp, /\*\.insytech\.mx|https:\/\/insytech\.mx|stats\.insytech\.mx\/|http:\/\/stats/);
    });
});

describe('tracker in the built pages', { skip: NO_DIST }, () => {
    const pages = readdirSync(CLIENT, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));

    test('every page has exactly one tracker with the build id, or none has any', () => {
        assert.ok(pages.length > 10, 'dist/client has too few pages');
        const expected = process.env.PUBLIC_UMAMI_WEBSITE_ID || undefined;
        const ids = new Set();
        let withTracker = 0;
        for (const file of pages) {
            const tags = readFileSync(new URL(file, CLIENT), 'utf8').match(TRACKER) ?? [];
            assert.ok(tags.length <= 1, `${file}: ${tags.length} trackers`);
            if (tags.length === 0) continue;
            withTracker++;
            const [tag] = tags;
            assert.match(tag, /\sdefer[\s>=]/, `${file}: tracker without defer`);
            assert.equal(attr(tag, 'data-domains'), 'insytech.mx', `${file}: data-domains`);
            const id = attr(tag, 'data-website-id');
            assert.ok(id, `${file}: tracker without data-website-id`);
            ids.add(id);
        }
        if (expected) {
            assert.equal(withTracker, pages.length, 'some page lacks the tracker');
            assert.deepEqual([...ids], [expected]);
        } else {
            assert.ok(withTracker === 0 || withTracker === pages.length, `${withTracker}/${pages.length} pages carry the tracker`);
            assert.ok(ids.size <= 1, `several website ids: ${[...ids]}`);
        }
    });
});

const NO_TRACKER = NO_DIST || (!page('/').match(TRACKER) && 'dist/ was built without PUBLIC_UMAMI_WEBSITE_ID');

describe('rejecting stops Umami', { skip: NO_TRACKER }, () => {
    const PAYLOAD = { url: '/', name: 'cta_click' };
    const denied = () => {
        throw new DOMException('denied', 'SecurityError');
    };

    /**
     * Opens a built page: runs its inline scripts up to the tracker, in order,
     * and then the banner. send() does what the tracker does before its fetch:
     * the umami.disabled flag, then the data-before-send global, looked up on
     * every send. It returns the payload that would leave, or undefined.
     * consentCalls has the banner's fetches, each with the state it left behind.
     */
    function open({ file = 'index.html', store = {}, cookie = '', storageThrows = false, cookiesBlocked = false, fetchFails } = {}) {
        const html = readFileSync(new URL(file, CLIENT), 'utf8');
        const [tag] = html.match(TRACKER);
        const inline = (part) => [...part.matchAll(/<script\b(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)];
        const items = new Map(Object.entries(store));
        const element = () => {
            const attributes = new Set(['hidden']);
            return Object.assign(new EventTarget(), {
                setAttribute: (name) => attributes.add(name),
                removeAttribute: (name) => attributes.delete(name),
                isHidden: () => attributes.has('hidden'),
            });
        };
        const elements = {
            '[data-cookie-banner]': element(),
            '[data-cc-accept]': element(),
            '[data-cc-reject]': element(),
        };
        const jar = new Map(cookie ? [cookie.split('=')] : []);
        const document = Object.assign(new EventTarget(), {
            readyState: 'complete',
            querySelector: (selector) => elements[selector] ?? null,
            querySelectorAll: () => [],
            createElement: () => ({}),
            head: { appendChild() {} },
        });
        Object.defineProperty(document, 'cookie', {
            get: () => [...jar].map((pair) => pair.join('=')).join('; '),
            set: (value) => cookiesBlocked || jar.set(...value.split(';')[0].split('=')),
        });
        const localStorage = {
            getItem: (key) => items.get(key) ?? null,
            setItem: (key, value) => items.set(key, value),
            removeItem: (key) => items.delete(key),
        };
        const window = Object.assign(new EventTarget(), {
            document, URLSearchParams, CustomEvent, location: { hostname: 'insytech.mx', pathname: '/', search: '' },
        });
        window.addEventListener = window.addEventListener.bind(window);
        window.dispatchEvent = window.dispatchEvent.bind(window);
        window.window = window;
        const consentCalls = [];
        const isHidden = elements['[data-cookie-banner]'].isHidden;
        window.fetch = (url, init) => {
            consentCalls.push({ url, init, stored: items.get('cookieConsent'), hidden: isHidden() });
            if (fetchFails === 'throws') throw new TypeError('fetch failed');
            return fetchFails === 'rejects' ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve();
        };
        Object.defineProperty(window, 'localStorage', { get: storageThrows ? denied : () => localStorage });
        const context = createContext(window);

        for (const [, , code] of inline(html.slice(0, html.indexOf(tag)))) runInContext(code, context);
        const banner = inline(html).find(([, , code]) => code.includes('[data-cc-reject]'));
        assert.ok(banner, 'the banner script is not inline');
        runInContext(banner[2], context);

        return {
            window,
            items,
            consentCalls,
            isHidden,
            click: (button) => elements[`[data-cc-${button}]`].dispatchEvent(new Event('click')),
            send(type = 'event', payload = PAYLOAD) {
                if (!storageThrows && items.get('umami.disabled')) return undefined;
                const hook = window[attr(tag, 'data-before-send')];
                return (typeof hook === 'function' ? hook(type, payload) : payload) || undefined;
            },
        };
    }

    test('without a decision, or accepted, the payload leaves unchanged', () => {
        assert.equal(open().send(), PAYLOAD);
        assert.equal(open({ store: { cookieConsent: 'accepted' } }).send(), PAYLOAD);
    });

    for (const [name, state] of [
        ['in localStorage', { store: { cookieConsent: 'rejected' } }],
        ['only in the cookie', { cookie: 'cookie_consent=rejected' }],
        ['only in the cookie, with a localStorage that throws', { cookie: 'cookie_consent=rejected', storageThrows: true }],
    ]) {
        test(`rejected before the visit ${name}: nothing leaves, of any type`, () => {
            const visit = open(state);
            for (const type of ['event', 'identify', 'performance', 'error']) assert.equal(visit.send(type), undefined, type);
        });
    }

    test('localStorage wins over the cookie, as in attribution.ts', () => {
        assert.equal(open({ store: { cookieConsent: 'accepted' }, cookie: 'cookie_consent=rejected' }).send(), PAYLOAD);
    });

    for (const storageThrows of [false, true]) {
        test(`Rechazar stops the next send and Aceptar resumes it${storageThrows ? ', with a localStorage that throws' : ''}`, () => {
            const visit = open({ storageThrows });
            assert.equal(visit.send(), PAYLOAD);
            visit.click('reject');
            assert.equal(visit.send(), undefined);
            visit.click('accept');
            assert.equal(visit.send(), PAYLOAD);
        });
    }

    test('Rechazar stops Umami when the browser blocks all site data', () => {
        const visit = open({ storageThrows: true, cookiesBlocked: true });
        visit.click('reject');
        assert.equal(visit.send(), undefined);
        visit.click('accept');
        assert.equal(visit.send(), PAYLOAD);
    });

    test('GA4 honors the rejection cookie with a localStorage that throws', () => {
        if (!readFileSync(new URL('index.html', CLIENT), 'utf8').includes('ga-disable-')) return;
        assert.equal(typeof open({ storageThrows: true }).window.gtag, 'function');
        assert.equal(open({ storageThrows: true, cookie: 'cookie_consent=rejected' }).window.gtag, undefined);
    });

    test('the decision never touches the internal-traffic flag', () => {
        const visitor = open();
        visitor.click('reject');
        assert.equal(visitor.items.has('umami.disabled'), false);
        const team = open({ store: { 'umami.disabled': '1' } });
        team.click('reject');
        team.click('accept');
        assert.equal(team.items.get('umami.disabled'), '1');
        assert.equal(team.send(), undefined);
    });

    for (const [button, decision] of [['accept', 'accepted'], ['reject', 'rejected']]) {
        test(`a click on ${button} is counted once, with only the decision, after it applied`, () => {
            const visit = open();
            visit.click(button);
            assert.equal(visit.consentCalls.length, 1);
            const [{ url, init, stored, hidden }] = visit.consentCalls;
            assert.equal(url, '/api/consent/');
            assert.equal(init.method, 'POST');
            assert.equal(init.keepalive, true);
            assert.equal(init.credentials, 'omit');
            assert.deepEqual(JSON.parse(init.body), { decision });
            assert.equal(stored, decision);
            assert.equal(hidden, true);
        });
    }

    test('a banner that is shown and ignored counts nothing', () => {
        const visit = open();
        assert.equal(visit.isHidden(), false);
        assert.equal(visit.consentCalls.length, 0);
    });

    test('internal traffic decides without being counted', () => {
        const team = open({ store: { 'umami.disabled': '1' } });
        team.click('reject');
        assert.equal(team.consentCalls.length, 0);
        assert.equal(team.items.get('cookieConsent'), 'rejected');
        assert.equal(team.isHidden(), true);
    });

    test('a localStorage that throws still counts the click', () => {
        const visit = open({ storageThrows: true });
        visit.click('reject');
        assert.equal(visit.consentCalls.length, 1);
    });

    for (const fetchFails of ['throws', 'rejects']) {
        test(`the decision applies when fetch ${fetchFails}`, async () => {
            const visit = open({ fetchFails });
            visit.click('reject');
            // An unhandled rejection would fail the test here.
            await new Promise((resolve) => setImmediate(resolve));
            assert.equal(visit.consentCalls.length, 1);
            assert.equal(visit.items.get('cookieConsent'), 'rejected');
            assert.equal(visit.isHidden(), true);
            assert.equal(visit.send(), undefined);
        });
    }

    test('every page defines the hook before the tracker', () => {
        const pages = readdirSync(CLIENT, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
        for (const file of pages) {
            const visit = open({ file, store: { cookieConsent: 'rejected' } });
            assert.equal(visit.send(), undefined, file);
        }
    });
});

describe('cta_click on the primary CTAs', { skip: NO_DIST }, () => {
    const blogPost = readdirSync(new URL('blog/', CLIENT), { withFileTypes: true }).find((d) => d.isDirectory())?.name;
    // Page -> CTA locations it must carry (the navbar one is on every page).
    const expected = {
        '/': ['navbar', 'hero', 'process'],
        '/contact/': ['navbar'],
        '/vision/': ['navbar', 'hero', 'cta_section'],
        '/tracking/': ['navbar', 'hero', 'cta_section'],
        [`/blog/${blogPost}/`]: ['navbar', 'post_cta'],
    };

    for (const [path, locations] of Object.entries(expected)) {
        test(`${path} tags ${locations.join(', ')}`, () => {
            const html = page(path);
            const tags = [...html.matchAll(/<(a|button)\b[^>]*\sdata-umami-event="cta_click"[^>]*>/g)].map(([tag]) => tag);
            const found = new Set(tags.map((tag) => attr(tag, 'data-umami-event-location')));
            assert.ok(!found.has(undefined), `${path}: a cta_click without location`);
            for (const location of locations) assert.ok(found.has(location), `${path}: no cta_click at ${location}`);
            // Only on links and buttons: Umami binds clicks to <a>/<button> only.
            assert.equal((html.match(/data-umami-event="cta_click"/g) ?? []).length, tags.length, `${path}: cta_click on another element`);
        });
    }

    test(`the blog post marks its end and its closing CTA for guide_read`, () => {
        const html = page(`/blog/${blogPost}/`);
        assert.match(html, new RegExp(`data-guide-end[^>]*data-guide-slug="${blogPost}"|data-guide-slug="${blogPost}"[^>]*data-guide-end`));
        assert.match(html, /<aside\b[^>]*\sdata-post-cta[\s>]/);
    });
});

describe('lead_submit and the internal flag (source)', () => {
    test('lead_submit is sent once, only after /api/lead/ answers 2xx', () => {
        const form = source('src/components/sections/FormBase.astro');
        assert.equal((form.match(/lead_submit/g) ?? []).length, 1, 'lead_submit must appear exactly once');
        assert.match(
            form,
            /fetch\("\/api\/lead\/",[\s\S]*?\}\)\s*(?:\/\/[^\n]*\n\s*)*\.then\(\((\w+)\) => \{\s*if \(\1\.ok\) track\("lead_submit", \{ form_location: source \}\);/,
        );
        // Never from a click: the form only listens to submit.
        assert.doesNotMatch(form, /addEventListener\("click"/);
    });

    test('generate_lead is sent once, in the same 2xx handler as lead_submit', () => {
        const form = source('src/components/sections/FormBase.astro');
        assert.equal((form.match(/"generate_lead"/g) ?? []).length, 1, 'generate_lead must appear exactly once');
        assert.match(
            form,
            /\.then\(\((\w+)\) => \{\s*if \(\1\.ok\) track\("lead_submit",[^;]*;\s*if \(\1\.ok\)\s*\(window as any\)\.gtag\?\.\("event", "generate_lead", \{\s*form_location: source,?\s*\}\);\s*\}\)/,
        );
    });

    test('/?interno=1 sets umami.disabled and /?interno=0 removes it', () => {
        const ga = source('src/components/elements/GoogleAnalytics.astro');
        assert.match(ga, /if \(p === '1'\) \{[^}]*localStorage\.setItem\('umami\.disabled', '1'\)/);
        assert.match(ga, /else if \(p === '0'\) \{[^}]*localStorage\.removeItem\('umami\.disabled'\)/);
    });
});
