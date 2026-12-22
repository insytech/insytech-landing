import type { APIRoute } from "astro";

// Counts how many times «Aceptar» and «Rechazar» are pressed, and nothing else.
// The browser sends only the decision and this server adds the event to Umami
// as itself, so someone who rejects is counted without being measured. Never
// forward or log anything from the visitor's request here (IP, user agent,
// language, referrer, page, cookies): the privacy notice promises it.
export const prerender = false;

const UMAMI_URL = "https://stats.insytech.mx/api/send";
const UMAMI_TIMEOUT_MS = 3000;
// Public, inlined at build time like the tracker's (UmamiAnalytics.astro).
const WEBSITE_ID = import.meta.env.PUBLIC_UMAMI_WEBSITE_ID;
// Fixed, never the visitor's. An ordinary browser, because Umami drops requests
// whose User-Agent looks like a bot.
const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const MAX_BODY_CHARS = 256;

const EVENTS = new Map<unknown, string>([
    ["accepted", "consent_accept"],
    ["rejected", "consent_reject"],
]);

const logFailure = (detail: string | number) => console.error(`[consent] CONSENT_COUNT_FAILED: ${detail}`);

/** Add one event to Umami. Failures are logged and swallowed, with no retries. */
async function count(name: string): Promise<void> {
    if (!WEBSITE_ID) return;
    try {
        const res = await fetch(UMAMI_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
            body: JSON.stringify({
                type: "event",
                payload: { website: WEBSITE_ID, hostname: "insytech.mx", url: "/", name },
            }),
            signal: AbortSignal.timeout(UMAMI_TIMEOUT_MS),
        });
        // A request dropped as a bot also answers 200, but without a sessionId.
        if (!res.ok || !(await res.json())?.sessionId) logFailure(res.status);
    } catch (err) {
        logFailure(err instanceof Error ? err.name : "unknown error");
    }
}

export const POST: APIRoute = async ({ request, url: requestUrl }) => {
    // Same gate as lead.ts. An opaque origin ("null") does not parse: foreign too.
    const origin = request.headers.get("origin");
    if (origin && URL.parse(origin)?.host !== requestUrl.host) {
        return new Response(null, { status: 403 });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return new Response(null, { status: 413 });

    let name: string | undefined;
    try {
        name = EVENTS.get(JSON.parse(raw)?.decision);
    } catch {
        // Invalid JSON: no name, same 400 as an unknown decision.
    }
    if (!name) return new Response(null, { status: 400 });

    await count(name);
    return new Response(null, { status: 204 });
};
