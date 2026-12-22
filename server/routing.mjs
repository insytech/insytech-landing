import { createHash } from 'node:crypto';

/* What used to live in Vercel's routing table, now applied by server.mjs in
 * front of the @astrojs/node handler. It lives here and not in
 * src/middleware.ts because Astro middleware only runs for on-demand routes:
 * every prerendered page and everything under /_astro is a static file and
 * would go out with no redirect and no headers. Traefik adds none of this. */

// Rutas heredadas -> destino, como 301 reales y en un solo salto.
// No se usa `redirects` de Astro: en output 'static' genera páginas con
// <meta refresh> que responden 200, y Bing las contaba como páginas con título
// corto y sin contenido.
// La comparación distingue mayúsculas a propósito: '/Contact/' -> '/contact/'
// sin distinguirlas redirigiría /contact/ a sí misma en bucle.
export const LEGACY_REDIRECTS = {
    '/automatizacion': '/control/',
    '/Contact': '/contact/',
    // Nunca existió, pero hay visitantes que escriben la URL en español.
    '/contacto': '/contact/',
    '/Privacy': '/privacy/',
};

// The rule Vercel emitted for trailingSlash 'always': a path whose last segment
// has no dot gets a slash. A dot means a file (robots.txt, /_astro/x.js).
const MISSING_TRAILING_SLASH = /^\/((?:[^/]+\/)*[^/.]+)$/;

/**
 * The redirect, if any, for a request path. Legacy routes go first so that
 * /automatizacion resolves in one hop instead of 308 then 301.
 * @param {string} pathname raw request path, without the query
 * @param {string} search the query including its '?', or ''
 * @returns {{ status: 301 | 308, location: string } | undefined}
 */
export function redirectFor(pathname, search) {
    // Both /automatizacion and /automatizacion/ match, exactly as written.
    const route = pathname.replace(/(.)\/$/, '$1');
    if (Object.hasOwn(LEGACY_REDIRECTS, route)) {
        return { status: 301, location: LEGACY_REDIRECTS[/** @type {keyof typeof LEGACY_REDIRECTS} */ (route)] + search };
    }
    // 308, not 301: it keeps the method and body, so a POST to /api/lead
    // still arrives as a POST at /api/lead/.
    if (MISSING_TRAILING_SLASH.test(pathname)) return { status: 308, location: `${pathname}/${search}` };
    return undefined;
}

// An inline script is any <script> without a src attribute. JSON-LD is not
// executed, so it needs no hash.
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
// Inline event handlers, such as the onload="this.media='all'" that loads the
// Google Fonts stylesheet without blocking render.
const EVENT_HANDLER = /\son[a-z]+="([^"]*)"/gi;

const sha256 = (/** @type {string} */ text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/**
 * CSP sources for every inline script in the given HTML. Computed from the
 * built output, never written by hand: any edit to an inline script (the GA
 * snippet, the island loader Astro inlines) would silently fall out of date.
 * @param {string[]} htmlDocuments
 */
export function inlineScriptHashes(htmlDocuments) {
    const hashes = new Set();
    for (const html of htmlDocuments) {
        for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT)) {
            if (!body || /type=["']?application\/ld\+json/i.test(attrs)) continue;
            hashes.add(sha256(body));
        }
    }
    return [...hashes];
}

/**
 * CSP sources for every inline event handler. They only apply with
 * 'unsafe-hashes', which allows exactly these handler texts and nothing else.
 * @param {string[]} htmlDocuments
 */
export function eventHandlerHashes(htmlDocuments) {
    const hashes = new Set();
    for (const html of htmlDocuments) {
        for (const [, body] of html.matchAll(EVENT_HANDLER)) hashes.add(sha256(body.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&')));
    }
    return [...hashes];
}

// GA4 (gtag.js), following Google's CSP guide for GA4 with Google signals: the
// tag loads from googletagmanager.com and beacons go to google-analytics.com,
// analytics.google.com, doubleclick.net and google.com/google.com.mx.
const GA_CONNECT = [
    'https://*.google-analytics.com',
    'https://*.analytics.google.com',
    'https://*.googletagmanager.com',
    'https://*.g.doubleclick.net',
    'https://*.google.com',
    'https://*.google.com.mx',
];
// Umami, self-hosted: the tracker (insights.js) and its beacon (/api/send) both
// live on this one host, so it only needs script-src and connect-src.
const UMAMI = 'https://stats.insytech.mx';
// Cloudflare Turnstile on the contact form: its script and the iframe it draws.
const TURNSTILE = 'https://challenges.cloudflare.com';
const GA_IMG = ['https://*.google-analytics.com', 'https://*.googletagmanager.com', 'https://*.g.doubleclick.net', 'https://*.google.com', 'https://*.google.com.mx'];

/**
 * The headers every response carries.
 * @param {{ scriptHashes: string[], handlerHashes: string[] }} hashes
 */
export function securityHeaders({ scriptHashes, handlerHashes }) {
    const csp = [
        "default-src 'self'",
        [
            "script-src 'self'",
            ...(handlerHashes.length ? ["'unsafe-hashes'", ...handlerHashes] : []),
            ...scriptHashes,
            'https://www.googletagmanager.com',
            UMAMI,
            TURNSTILE,
        ].join(' '),
        // 'unsafe-inline' stays for styles only: the markup carries hundreds of
        // style="" attributes (React islands, Astro) and a hash cannot cover
        // them. Styles cannot run code; scripts get no such pass.
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        // blob: for three.js textures; transparenttextures for one background.
        ["img-src 'self' data: blob: https://www.transparenttextures.com", ...GA_IMG].join(' '),
        // Web3Forms sends the mail from the browser (FormBase.astro); /api/lead/ is 'self'.
        ["connect-src 'self' https://api.web3forms.com", ...GA_CONNECT, UMAMI].join(' '),
        "media-src 'self'",
        // The Google Maps embed on /contact/ and the Turnstile widget.
        `frame-src https://www.google.com ${TURNSTILE}`,
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ].join('; ');

    return {
        // Sin includeSubDomains: crm, projects, purchasing y plane viven en otros
        // servidores y no controlamos su HTTPS desde aquí.
        'Strict-Transport-Security': 'max-age=63072000',
        'Content-Security-Policy': csp,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), accelerometer=(), gyroscope=(), magnetometer=()',
    };
}
