/* Production entry: the @astrojs/node standalone handler behind our own
 * node:http server.
 *
 * The adapter still serves the static files (with the immutable cache header
 * on /_astro/*), renders the /api/ routes and answers unknown paths with the built
 * 404 page and status 404. In front of it this file applies what Vercel's
 * routing table used to: the legacy 301s, the trailing-slash 308 and the
 * security headers on every response (see routing.mjs).
 *
 * HOST and PORT come from the environment (Dockerfile: 0.0.0.0:4321). TLS ends
 * at Traefik. */
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventHandlerHashes, inlineScriptHashes, redirectFor, securityHeaders } from './routing.mjs';

const CLIENT_DIR = fileURLToPath(new URL('../dist/client/', import.meta.url));

// Import the adapter without letting it listen on its own.
process.env.ASTRO_NODE_AUTOSTART = 'disabled';
const { handler } = await import('../dist/server/entry.mjs');

const html = readdirSync(CLIENT_DIR, { recursive: true })
    .filter((file) => String(file).endsWith('.html'))
    .map((file) => readFileSync(join(CLIENT_DIR, String(file)), 'utf8'));
const headers = Object.entries(
    securityHeaders({ scriptHashes: inlineScriptHashes(html), handlerHashes: eventHandlerHashes(html) }),
);

const host = process.env.HOST ?? '0.0.0.0';
const port = Number(process.env.PORT ?? 4321);

const server = http.createServer((req, res) => {
    for (const [name, value] of headers) res.setHeader(name, value);

    const url = req.url ?? '/';
    const queryAt = url.indexOf('?');
    const pathname = queryAt === -1 ? url : url.slice(0, queryAt);
    const search = queryAt === -1 ? '' : url.slice(queryAt);

    const redirect = redirectFor(pathname, search);
    if (redirect) {
        res.writeHead(redirect.status, { Location: redirect.location });
        res.end();
        return;
    }
    handler(req, res);
});

// Above Traefik's 90 s backend idle timeout: if Node closed a pooled socket
// first, Traefik could reuse it mid-close and answer 502, and a POST /api/lead/
// is not retried.
server.keepAliveTimeout = 95_000;
server.headersTimeout = 96_000;

server.listen(port, host, () => console.log(`insytech-landing listening on http://${host}:${port}`));

/* Node as PID 1 gets no default signal handling, so `docker stop` would wait
 * out its timeout and SIGKILL. Close idle sockets now and give in-flight
 * requests a few seconds before forcing the exit. */
const shutdown = () => {
    setTimeout(() => process.exit(1), 5000).unref();
    server.close(() => process.exit(0));
    server.closeIdleConnections();
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
