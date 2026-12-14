/**
 * The sitemap <lastmod> of non-blog pages comes from src/data/page-lastmod.json,
 * which `pnpm lastmod` generates from git history (the Docker build has no git).
 * Checks that the committed manifest is current and that the built sitemap
 * carries exactly its dates: never a made-up one for a page without an entry.
 *
 * Run: pnpm build && pnpm test
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../scripts/page-lastmod.mjs', import.meta.url));
const MANIFEST = new URL('../src/data/page-lastmod.json', import.meta.url);
const SITEMAP = new URL('../dist/client/sitemap-0.xml', import.meta.url);

describe('page lastmod manifest', () => {
    test('the committed manifest matches git history (pnpm lastmod --check)', () => {
        const result = spawnSync(process.execPath, [SCRIPT, '--check'], { cwd: ROOT, encoding: 'utf-8' });
        assert.equal(result.status, 0, `--check failed:\n${result.stdout}${result.stderr}`);
        assert.match(result.stdout, /up to date/);
    });

    test('the manifest is a sorted map of URL path to ISO date', () => {
        const manifest = JSON.parse(readFileSync(MANIFEST, 'utf-8'));
        const keys = Object.keys(manifest);
        assert.ok(keys.length > 0, 'manifest is empty');
        assert.deepEqual(keys, [...keys].sort());
        for (const [url, date] of Object.entries(manifest)) {
            assert.match(url, /^\/([^/]+\/)*$/, `${url} is not a URL path with a trailing slash`);
            assert.equal(new Date(date).toISOString(), date, `${url}: ${date} is not an ISO date`);
        }
    });
});

describe('built sitemap', { skip: !existsSync(SITEMAP) && 'dist/ is missing: run pnpm build first' }, () => {
    test('non-blog pages carry exactly the manifest lastmod, and nothing else', () => {
        const manifest = JSON.parse(readFileSync(MANIFEST, 'utf-8'));
        const xml = readFileSync(SITEMAP, 'utf-8');
        const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, body]) => ({
            path: new URL(/<loc>([^<]+)<\/loc>/.exec(body)[1]).pathname,
            lastmod: /<lastmod>([^<]+)<\/lastmod>/.exec(body)?.[1],
        }));
        assert.ok(urls.length > 0, 'sitemap has no URLs');

        let checked = 0;
        for (const { path, lastmod } of urls) {
            if (/^\/blog\/[^/]+\/$/.test(path)) continue; // posts: frontmatter dates
            checked++;
            // An entry means exactly that date; no entry means no <lastmod> at all.
            assert.equal(lastmod, manifest[path], `${path}: sitemap lastmod ${lastmod} != manifest ${manifest[path]}`);
        }
        assert.ok(checked > 0, 'sitemap has no non-blog URLs');
    });
});
