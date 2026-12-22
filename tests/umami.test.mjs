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
 * To prove both cases: `pnpm build && pnpm test`, then
 * `PUBLIC_UMAMI_WEBSITE_ID=<uuid> pnpm build && PUBLIC_UMAMI_WEBSITE_ID=<uuid> pnpm test`.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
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
