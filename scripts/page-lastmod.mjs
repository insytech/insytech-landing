/**
 * Genera src/data/page-lastmod.json: URL -> fecha del último commit que tocó el
 * contenido de cada página que no es del blog. astro.config.mjs lo lee para el
 * <lastmod> del sitemap, porque el build de Docker no tiene historia de git
 * (.dockerignore excluye .git y la imagen slim no trae git).
 *
 *   pnpm lastmod            reescribe el manifiesto
 *   pnpm lastmod --check    sale con código 1 si el manifiesto no coincide con git
 *
 * La fecha honesta es el último commit que tocó lo que la página muestra: su
 * archivo en src/pages más los componentes que importa, recorridos de forma
 * transitiva. Se excluye el cromo del sitio (src/components/elements: navbar,
 * footer, SEO, cookies), los layouts y las utilidades, porque un cambio ahí no
 * cambia el contenido de la página. El propio manifiesto (src/data) tampoco
 * cuenta, así que regenerarlo no mueve ninguna fecha.
 *
 * En un clon superficial, el commit frontera aparenta haber creado todos los
 * archivos, así que su fecha sería falsa: si el último commit de una página es
 * frontera, la página se queda sin entrada (y sin lastmod). Nunca se usa la
 * fecha del build, que haría creer a los crawlers que todo cambió en cada deploy.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const srcDir = path.join(rootDir, 'src');
const pagesDir = path.join(srcDir, 'pages');
const blogDir = path.join(srcDir, 'content', 'blog');
const manifestPath = path.join(srcDir, 'data', 'page-lastmod.json');
const manifestRel = path.relative(rootDir, manifestPath);

/** @type {Record<string, string>} */
const aliasRoots = { '@components': 'components', '@layouts': 'layouts', '@utils': 'utils' };
const sourceExts = ['', '.astro', '.tsx', '.jsx', '.ts', '.js'];

/**
 * @param {string} fromFile
 * @param {string} spec
 */
function resolveImport(fromFile, spec) {
    let base;
    if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
    else {
        const alias = Object.keys(aliasRoots).find((a) => spec.startsWith(`${a}/`));
        if (!alias) return undefined;
        base = path.join(srcDir, aliasRoots[alias], spec.slice(alias.length + 1));
    }
    return sourceExts.map((ext) => base + ext).find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
}

/** @param {string} entry */
function contentFiles(entry) {
    const seen = new Set();
    const pending = [entry];
    while (pending.length) {
        const file = /** @type {string} */ (pending.pop());
        if (seen.has(file)) continue;
        seen.add(file);
        const raw = fs.readFileSync(file, 'utf-8');
        for (const [, spec] of raw.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) {
            const resolved = resolveImport(file, spec);
            if (!resolved) continue;
            const rel = path.relative(srcDir, resolved);
            if (rel.startsWith('pages') || (rel.startsWith('components') && !rel.startsWith(path.join('components', 'elements')))) {
                pending.push(resolved);
            }
        }
    }
    return [...seen];
}

/** @param {string[]} args */
const git = (args) => execFileSync('git', args, { cwd: rootDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** @param {string[]} boundaries @param {string[]} files */
function gitLastmod(boundaries, files) {
    const [hash, date] = git(['log', '-1', '--format=%H %cI', '--', ...files]).split(' ');
    if (!hash || boundaries.includes(hash)) return undefined;
    return new Date(date).toISOString();
}

function computeManifest() {
    try {
        git(['rev-parse', '--show-toplevel']);
    } catch (error) {
        throw new Error(`page-lastmod needs git and the repository history (${/** @type {Error} */ (error).message.split('\n')[0]})`);
    }
    const shallowFile = path.resolve(rootDir, git(['rev-parse', '--git-path', 'shallow']));
    const boundaries = fs.existsSync(shallowFile) ? fs.readFileSync(shallowFile, 'utf-8').split('\n').filter(Boolean) : [];

    /** @type {Record<string, string>} */
    const manifest = {};
    for (const file of fs.readdirSync(pagesDir, { recursive: true })) {
        const full = path.join(pagesDir, String(file));
        if (!full.endsWith('.astro') || full.includes('[')) continue;
        const route = `/${path.relative(pagesDir, full).replace(/(^|\/)index\.astro$/, '$1').replace(/\.astro$/, '')}`;
        const url = route === '/' ? '/' : `${route.replace(/\/$/, '')}/`;
        // El listado del blog pinta los títulos de la colección, que no se importa:
        // un cambio en un post también cambia /blog/.
        const files = contentFiles(full);
        if (url === '/blog/') files.push(blogDir);
        const lastmod = gitLastmod(boundaries, files);
        if (lastmod) manifest[url] = lastmod;
    }
    const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    return { manifest: sorted, shallow: boundaries.length > 0 };
}

const serialize = (/** @type {Record<string, string>} */ manifest) => `${JSON.stringify(manifest, null, 4)}\n`;

function main() {
    const check = process.argv.includes('--check');
    const { manifest, shallow } = computeManifest();

    if (!check) {
        fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
        fs.writeFileSync(manifestPath, serialize(manifest));
        console.log(`Wrote ${manifestRel} (${Object.keys(manifest).length} pages).`);
        if (shallow) console.warn('Warning: shallow clone; pages last changed at a boundary commit have no entry. Run `git fetch --unshallow` first.');
        return;
    }

    /** @type {Record<string, string>} */
    let committed = {};
    let raw = '';
    if (fs.existsSync(manifestPath)) {
        raw = fs.readFileSync(manifestPath, 'utf-8');
        committed = JSON.parse(raw);
    }
    const problems = [];
    for (const [url, date] of Object.entries(manifest)) {
        if (!(url in committed)) problems.push(`  missing  ${url}  (git: ${date})`);
        else if (committed[url] !== date) problems.push(`  stale    ${url}  (manifest: ${committed[url]}, git: ${date})`);
    }
    for (const url of Object.keys(committed)) {
        if (!(url in manifest)) problems.push(`  extra    ${url}  (manifest: ${committed[url]}, git: no date)`);
    }
    if (!problems.length && raw !== serialize(manifest)) problems.push('  format   not sorted/pretty-printed as `pnpm lastmod` writes it');

    if (problems.length) {
        console.error(`${manifestRel} is out of date with git history:\n${problems.join('\n')}\nRun \`pnpm lastmod\` and commit the result.`);
        if (shallow) console.error('Note: this is a shallow clone; run `git fetch --unshallow` before trusting this result.');
        process.exitCode = 1;
        return;
    }
    console.log(`${manifestRel} is up to date (${Object.keys(manifest).length} pages).`);
}

try {
    main();
} catch (error) {
    console.error(`page-lastmod: ${/** @type {Error} */ (error).message}`);
    process.exitCode = 1;
}
