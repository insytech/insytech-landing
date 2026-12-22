/**
 * Ad attribution (src/scripts/attribution.ts): what is captured from the URL,
 * when a stored record is replaced, expired or deleted, and what the consent
 * decision does to it. The module runs against a fake window and localStorage.
 * The last blocks check the built pages.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';

const MODULE = new URL('../src/scripts/attribution.ts', import.meta.url).href;
const CLIENT = new URL('../dist/client/', import.meta.url);
const NO_DIST = !existsSync(new URL('index.html', CLIENT)) && 'dist/ is missing: run pnpm build first';
const KEY = 'insytechAttribution';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2027-01-02T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const globals = ['document', 'window', 'localStorage'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
let runs = 0;
let store;
let cookie;

const setGlobal = (key, descriptor) => Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });

beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: NOW });
    store = new Map();
    cookie = '';
    setGlobal('document', { value: { get cookie() { return cookie; } } });
    setGlobal('localStorage', {
        value: {
            getItem: (key) => store.get(key) ?? null,
            setItem: (key, value) => store.set(key, value),
            removeItem: (key) => store.delete(key),
        },
    });
});
afterEach(() => {
    mock.timers.reset();
    for (const [key, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
    }
});

/** Opens a page: a fresh copy of the module captures the given URL. */
async function visit(url) {
    const { pathname, search } = new URL(url, 'https://insytech.mx');
    const window = Object.assign(new EventTarget(), { location: { pathname, search } });
    setGlobal('window', { value: window });
    const { initAttribution, currentAttribution } = await import(`${MODULE}?run=${runs++}`);
    initAttribution();
    return {
        current: currentAttribution,
        decide: (detail) => window.dispatchEvent(new CustomEvent('cookie-consent', { detail })),
    };
}

const stored = () => (store.has(KEY) ? JSON.parse(store.get(KEY)) : undefined);
const seed = (record) => store.set(KEY, JSON.stringify({ landing_page: '/', clicked_at: iso(NOW - DAY), ...record }));

describe('capture', () => {
    test('every known parameter is stored with the landing path and the date', async () => {
        const known = {
            gclid: 'Cj0K-_aB', gbraid: 'gb1', wbraid: 'wb1',
            utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'plc mty', utm_term: 'plc', utm_content: 'ad1',
        };
        const page = await visit(`/control/?${new URLSearchParams({ ...known, fbclid: 'x', email: 'a@b.mx' })}`);
        const expected = { ...known, landing_page: '/control/', clicked_at: iso(NOW) };
        assert.deepEqual(stored(), expected);
        assert.deepEqual([...store.keys()], [KEY]);
        assert.deepEqual(page.current(), expected);
    });

    test('a URL without campaign parameters stores nothing', async () => {
        const page = await visit('/contact/?interno=1');
        assert.equal(store.size, 0);
        assert.equal(page.current(), undefined);
    });

    test('the record survives to another page', async () => {
        await visit('/control/?gclid=abc');
        const page = await visit('/contact/');
        assert.deepEqual(page.current(), { gclid: 'abc', landing_page: '/control/', clicked_at: iso(NOW) });
    });
});

describe('expiry and malformed records', () => {
    test('a record of exactly 90 days is still valid', async () => {
        seed({ gclid: 'abc', clicked_at: iso(NOW - 90 * DAY) });
        assert.equal((await visit('/')).current().gclid, 'abc');
    });

    test('a record older than 90 days is removed on load', async () => {
        seed({ gclid: 'abc', clicked_at: iso(NOW - 90 * DAY - 1) });
        const page = await visit('/');
        assert.equal(store.has(KEY), false);
        assert.equal(page.current(), undefined);
    });

    test('a record that expires while the page is open is not sent', async () => {
        seed({ gclid: 'abc', clicked_at: iso(NOW - 90 * DAY) });
        const page = await visit('/');
        mock.timers.tick(1);
        assert.equal(page.current(), undefined);
        assert.equal(store.has(KEY), false);
    });

    for (const raw of ['', '{', 'null', '"text"', '[]', '{"gclid":"abc"}', '{"gclid":"abc","clicked_at":"ayer"}', `{"clicked_at":"${iso(NOW)}"}`]) {
        test(`the malformed record ${JSON.stringify(raw)} is removed`, async () => {
            store.set(KEY, raw);
            const page = await visit('/');
            assert.equal(store.has(KEY), false);
            assert.equal(page.current(), undefined);
        });
    }
});

describe('replacement', () => {
    for (const id of ['gclid', 'gbraid', 'wbraid']) {
        test(`a new ${id} replaces the whole record`, async () => {
            seed({ gclid: 'old', utm_campaign: 'old' });
            await visit(`/vision/?${id}=new`);
            assert.deepEqual(stored(), { [id]: 'new', landing_page: '/vision/', clicked_at: iso(NOW) });
        });
    }

    test('only utm_* does not replace a record with a click ID', async () => {
        seed({ wbraid: 'old' });
        const before = stored();
        await visit('/vision/?utm_source=news');
        assert.deepEqual(stored(), before);
    });

    test('an invalid click ID with utm_* counts as only utm_*', async () => {
        seed({ gclid: 'old' });
        const before = stored();
        await visit('/vision/?gclid=a%20b&utm_source=news');
        assert.deepEqual(stored(), before);
    });

    for (const [name, record] of [
        ['has no click ID', { utm_source: 'old', utm_term: 'old' }],
        ['has a click ID but expired', { gclid: 'old', clicked_at: iso(NOW - 91 * DAY) }],
    ]) {
        test(`only utm_* replaces a record that ${name}`, async () => {
            seed(record);
            await visit('/vision/?utm_source=news');
            assert.deepEqual(stored(), { utm_source: 'news', landing_page: '/vision/', clicked_at: iso(NOW) });
        });
    }

    test('a URL with none of them changes nothing', async () => {
        seed({ gclid: 'old' });
        const before = stored();
        await visit('/vision/?a=1');
        assert.deepEqual(stored(), before);
    });

    test('reloading the same click ID keeps the original date', async () => {
        await visit('/control/?gclid=abc');
        mock.timers.tick(5 * DAY);
        await visit('/control/?gclid=abc');
        assert.equal(stored().clicked_at, iso(NOW));
    });

    test('the same letters in another case are another click', async () => {
        seed({ gclid: 'abc' });
        await visit('/?gclid=ABC');
        assert.deepEqual([stored().gclid, stored().clicked_at], ['ABC', iso(NOW)]);
    });
});

describe('validation', () => {
    const DATE = iso(NOW);
    let parse;
    beforeEach(async () => {
        ({ parseAttribution: parse } = await import(MODULE));
    });

    test('click IDs: 1 to 512 characters of A-Z a-z 0-9 _ -', () => {
        assert.deepEqual(parse({ gclid: 'x'.repeat(512) }), { gclid: 'x'.repeat(512) });
        for (const bad of ['', 'x'.repeat(513), 'a b', ' abc', 'abc\n', 'a<b', 'ñ', 5, null, ['abc'], {}]) {
            assert.deepEqual(parse({ gclid: bad, wbraid: 'ok' }), { wbraid: 'ok' }, JSON.stringify(bad));
            assert.equal(parse({ gclid: bad }), undefined, JSON.stringify(bad));
        }
    });

    test('utm values: trimmed, without control characters, cut at 200', () => {
        assert.deepEqual(parse({ utm_source: ' \u0000goo\ngle\u007f\u0085 ' }), { utm_source: 'google' });
        assert.deepEqual(parse({ utm_term: 'x'.repeat(201) }), { utm_term: 'x'.repeat(200) });
        for (const bad of ['', '  ', '\n', 5, null, {}]) assert.equal(parse({ utm_source: bad }), undefined);
    });

    // A strict JSON parser rejects a lone surrogate, which would lose the lead.
    test('cutting a utm value never leaves half an emoji', () => {
        assert.deepEqual(parse({ utm_term: `${'x'.repeat(199)}😀` }), { utm_term: 'x'.repeat(199) });
    });

    test('landing page: starts with "/" and has 200 characters at most', () => {
        const longest = `/${'x'.repeat(199)}`;
        assert.deepEqual(parse({ gclid: 'a', landing_page: longest }), { gclid: 'a', landing_page: longest });
        for (const bad of [`${longest}x`, 'https://evil.example/', '', 5]) {
            assert.deepEqual(parse({ gclid: 'a', landing_page: bad }), { gclid: 'a' });
        }
    });

    test('the date must be a valid ISO date', () => {
        assert.deepEqual(parse({ gclid: 'a', clicked_at: DATE }), { gclid: 'a', clicked_at: DATE });
        for (const bad of ['ayer', '2027-02-30T10:00:00.000Z', '2027-13-01T10:00:00.000Z', '1', NOW, null]) {
            assert.deepEqual(parse({ gclid: 'a', clicked_at: bad }), { gclid: 'a' }, String(bad));
        }
    });

    test('without a click ID or utm there is no attribution', () => {
        assert.equal(parse({ landing_page: '/', clicked_at: DATE }), undefined);
        for (const raw of [undefined, null, 'gclid', 5, true, [], ['gclid']]) assert.equal(parse(raw), undefined);
    });
});

describe('consent', () => {
    const reject = {
        'localStorage cookieConsent': () => store.set('cookieConsent', 'rejected'),
        'the cookie_consent cookie': () => (cookie = 'a=1; cookie_consent=rejected'),
    };
    for (const [name, apply] of Object.entries(reject)) {
        test(`rejected in ${name}: nothing is stored and an old record is deleted`, async () => {
            apply();
            seed({ gclid: 'old' });
            const page = await visit('/?gclid=new');
            assert.equal(store.has(KEY), false);
            assert.equal(page.current(), undefined);
        });
    }

    test('localStorage wins over the cookie, as in GoogleAnalytics.astro', async () => {
        store.set('cookieConsent', 'accepted');
        cookie = 'cookie_consent=rejected';
        assert.equal((await visit('/?gclid=abc')).current().gclid, 'abc');
    });

    test('rejecting after the capture deletes the record at once', async () => {
        const page = await visit('/?gclid=abc');
        store.set('cookieConsent', 'rejected');
        page.decide('rejected');
        assert.equal(store.has(KEY), false);
        assert.equal(page.current(), undefined);
    });

    test('rejecting in another tab: nothing is sent from this one', async () => {
        const page = await visit('/?gclid=abc');
        store.set('cookieConsent', 'rejected');
        assert.equal(page.current(), undefined);
        assert.equal(store.has(KEY), false);
    });

    test('accepting after a rejection captures the current URL', async () => {
        store.set('cookieConsent', 'rejected');
        const page = await visit('/ai/?gclid=abc');
        store.set('cookieConsent', 'accepted');
        page.decide('accepted');
        assert.deepEqual(stored(), { gclid: 'abc', landing_page: '/ai/', clicked_at: iso(NOW) });
    });
});

describe('storage unavailable', () => {
    const fail = () => {
        throw new DOMException('denied', 'SecurityError');
    };
    const broken = {
        'localStorage itself throws': () => setGlobal('localStorage', { get: fail }),
        'every method throws': () => setGlobal('localStorage', { value: { getItem: fail, setItem: fail, removeItem: fail } }),
        'only writing throws': () => (globalThis.localStorage.setItem = fail),
    };
    for (const [name, apply] of Object.entries(broken)) {
        test(`${name}: attribution works for this page only`, async () => {
            apply();
            const page = await visit('/?gclid=abc');
            assert.equal(page.current().gclid, 'abc');
            assert.equal((await visit('/contact/')).current(), undefined);
        });

        test(`${name}: rejecting still deletes it`, async () => {
            apply();
            const page = await visit('/?gclid=abc');
            page.decide('rejected');
            assert.equal(page.current(), undefined);
        });
    }

    test('a rejection kept only in the cookie is respected', async () => {
        broken['localStorage itself throws']();
        cookie = 'cookie_consent=rejected';
        assert.equal((await visit('/?gclid=abc')).current(), undefined);
    });
});

describe('built pages', { skip: NO_DIST }, () => {
    const html = (file) => readFileSync(new URL(file, CLIENT), 'utf8');
    const text = (file) => html(file).replace(/\s+/g, ' ');

    test('every page loads the capture script exactly once, as a file', () => {
        const pages = readdirSync(CLIENT, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
        assert.ok(pages.length > 10, 'dist/client has too few pages');
        for (const file of pages) {
            const tags = html(file).match(/<script type="module" src="\/_astro\/Attribution\.astro[^"]+\.js">/g) ?? [];
            assert.equal(tags.length, 1, `${file}: ${tags.length} capture scripts`);
        }
    });

    test('the privacy notice describes the attribution', () => {
        const page = text('privacy/index.html');
        for (const copy of [
            'Conocer qué anuncios o campañas dan origen a las solicitudes de contacto.',
            'Podemos anunciarnos en Google Ads. Si usted llega desde uno de nuestros anuncios, Google puede relacionar su visita con ese anuncio para informarnos de los resultados. No vendemos sus datos de navegación.',
            'Si usted llega desde un anuncio o un enlace de campaña, este sitio guarda en su navegador el identificador del clic, los datos de la campaña, la página de entrada y la fecha. Después de 90 días dejamos de usarlos y se borran en su siguiente visita. Si nos envía el formulario de contacto, recibimos esos datos junto con su solicitud. Si rechaza la medición, dejamos de guardarlos y borramos los que hubiera en su navegador.',
            'Fecha de actualización: 22 de diciembre de 2026',
        ]) assert.ok(page.includes(copy), `missing: ${copy}`);
        assert.ok(!page.includes('No utilizamos cookies de publicidad'));
    });

    test('no page has the old address or cites the law article', () => {
        const pages = readdirSync(CLIENT, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
        for (const file of pages) {
            assert.ok(!text(file).includes('249,'), `${file}: 249 without B`);
            assert.doesNotMatch(text(file), /artículo 8\b/, file);
        }
    });

    test('the legal name is in the notice, the terms and every page with the form', () => {
        const pages = readdirSync(CLIENT, { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
        const withForm = pages.filter((file) => html(file).includes('id="contact-form"'));
        assert.ok(withForm.length > 0, 'no page has the form');
        for (const file of ['privacy/index.html', 'terminos/index.html', ...withForm]) {
            assert.ok(text(file).includes('DISEÑO CONTROL Y SISTEMAS A LA MEDIDA, S.A. DE C.V.'), file);
        }
    });

    test('the cookie banner describes the attribution', () => {
        const page = text('index.html');
        assert.ok(page.includes('Si llegas por un anuncio nuestro, recordamos cuál fue. No vendemos tu navegación.'));
        assert.ok(!page.includes('No usamos cookies de publicidad'));
    });
});
