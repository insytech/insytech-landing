import type { APIRoute } from "astro";
import { parseAttribution, type Attribution } from "../../scripts/attribution";

// The one server route on an otherwise static site. It exists for a single
// reason: the CRM shared secret cannot live in the browser bundle.
//
// It deliberately does NOT send the email. Web3Forms' free plan rejects
// server-side submissions ("Use our API in client side... Pro plan is
// required"), so the mail stays a client-side call in FormBase.astro and this
// route only runs afterwards, once the mail — the lead's safety net — is out.
export const prerender = false;

// Agreed with the CRM as a CLOSED enum: an unknown slug is a 422 there, not a
// silent bucket. Adding a page with a form is a coordinated change in both
// repos — tell the CRM side before shipping one.
const FORM_SLUGS: Record<string, string> = {
    "/": "contacto-home",
    "/vision/": "contacto-vision",
    "/ai/": "contacto-ai",
    "/control/": "contacto-control",
    "/tracking/": "contacto-tracking",
    "/software/": "contacto-software",
    "/contact/": "contacto-contacto",
};
const KNOWN_SLUGS = new Set(Object.values(FORM_SLUGS));

// Field caps mirror the CRM's, so an oversized value is truncated here instead
// of coming back as a 422. `email` is the exception — see the guard below.
const LIMITS = { name: 200, company: 200, email: 320, phone: 50, message: 5000 };
// 16 KB for the form plus 4 KB for the attribution.
const MAX_BODY_BYTES = 20 * 1024;
const CRM_TIMEOUT_MS = 3000;

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const SITEVERIFY_TIMEOUT_MS = 5000;
const MAX_TOKEN_CHARS = 2048;

// Our own domain as the company: never a real lead. Anchored on both ends, so
// "Insytech" or "Grupo insytech.mx" still go through.
const OWN_DOMAIN = /^(https?:\/\/)?(www\.)?insytech\.mx\/?$/i;

const env = (key: string) => process.env[key]?.trim() || undefined;

type Lead = {
    form: string;
    name: string;
    company: string;
    email: string;
    phone: string;
    message: string;
    attribution?: Attribution;
};

/**
 * Check the Turnstile token with Cloudflare. Returns the status to answer when
 * the lead must stop here, or undefined when it may go on to the CRM.
 *
 * Logs carry fixed labels and Cloudflare's error codes only: never the token,
 * the secret or the lead.
 */
async function rejectUnverified(token: unknown): Promise<422 | 503 | undefined> {
    const secret = env("TURNSTILE_SECRET_KEY");
    if (!secret) {
        // Fail open: a config mistake turns off the filter, not the leads.
        console.error("[lead] TURNSTILE_UNCONFIGURED: TURNSTILE_SECRET_KEY unset, lead not verified");
        return undefined;
    }

    const unverified = (reason: string) => {
        console.error(`[lead] CRM_SKIP_UNVERIFIED: ${reason}`);
        return 422 as const;
    };
    if (typeof token !== "string" || token === "") return unverified("missing token");
    if (token.length > MAX_TOKEN_CHARS) return unverified("oversized token");

    try {
        const res = await fetch(SITEVERIFY_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ secret, response: token }),
            signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
        });
        const result = await res.json();
        if (typeof result?.success !== "boolean") throw new TypeError("unexpected siteverify response");

        const codes = [result["error-codes"] ?? []].flat();
        // Cloudflare's own failure, not a verdict on the token.
        if (codes.includes("internal-error")) throw new Error("siteverify internal-error");
        if (!result.success) return unverified(codes.join(", "));
        if (result.hostname !== "insytech.mx") return unverified("wrong hostname");
        if (result.action !== "contact") return unverified("wrong action");
        return undefined;
    } catch (err) {
        console.error(`[lead] CRM_SKIP_VERIFY_UNAVAILABLE: ${err instanceof Error ? err.name : "unknown error"}`);
        return 503;
    }
}

/**
 * Hand the lead to the CRM. Every failure — network, timeout, 4xx, 5xx — is
 * logged and swallowed. No automatic retries: the CRM does not dedupe in v1,
 * so a retry would create a duplicate lead.
 *
 * Each skip gets its own fixed CRM_SKIP_* label, so "why are no leads
 * arriving" is answered by a grep of the container logs (Dokploy) instead of
 * a reading.
 */
async function sendToCrm(lead: Lead): Promise<void> {
    const url = env("CRM_LEAD_URL");
    const key = env("CRM_LEAD_KEY");
    if (!url || !key) {
        // Both vars are set ONLY on the production app in Dokploy, deliberately:
        // any other deploy (a test app, a local container) falls through here,
        // so it can never create real leads in the production CRM. Copying
        // them to another app breaks that.
        // Loudest of the skips: it drops 100% of leads, not an edge case.
        console.error("[lead] CRM_SKIP_UNCONFIGURED: CRM_LEAD_URL/CRM_LEAD_KEY unset");
        return;
    }
    if (!KNOWN_SLUGS.has(lead.form)) {
        console.error(`[lead] CRM_SKIP_UNKNOWN_SLUG: "${lead.form}"`);
        return;
    }
    // A truncated address is a wrong address, and the CRM matches contacts by
    // email. Past 320 chars it is junk, so drop it rather than mismatch it.
    if (lead.email.length > LIMITS.email) {
        console.error(`[lead] CRM_SKIP_OVERSIZED_EMAIL: ${lead.email.length} chars`);
        return;
    }

    try {
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Insytech-Key": key,
            },
            body: JSON.stringify(lead),
            signal: AbortSignal.timeout(CRM_TIMEOUT_MS),
        });
        if (res.status === 201) return;

        const detail = await res.text().catch(() => "");
        // 401/403/404 all mean broken configuration rather than a bad payload:
        // a wrong key, a browser-origin call tripping the CRM's cross-site
        // guard, or the CRM not provisioned yet. A 404 also means CRM_LEAD_URL
        // was given a trailing slash — the CRM's router does not normalise it.
        const misconfigured = [401, 403, 404].includes(res.status);
        const label = misconfigured ? "CRM_SKIP_MISCONFIGURED" : "CRM_SKIP_REJECTED";
        console.error(`[lead] ${label}: ${res.status} ${detail}`);
    } catch (err) {
        console.error("[lead] CRM_SKIP_UNREACHABLE:", err);
    }
}

export const POST: APIRoute = async ({ request, url: requestUrl }) => {
    // Modest gate against off-site scripts posting straight at this route. Only
    // rejects when a browser actually declares a foreign origin; a missing
    // Origin (server-to-server, curl) is left alone.
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== requestUrl.host) {
        return new Response(null, { status: 403 });
    }

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return new Response(null, { status: 413 });

    let body: Record<string, unknown>;
    try {
        body = JSON.parse(raw);
    } catch {
        return new Response(null, { status: 400 });
    }

    const field = (key: string, max: number) =>
        String(body[key] ?? "")
            .trim()
            .slice(0, max);

    // Honeypot: a filled hidden field means a bot. Such a submission never gets
    // this far — Web3Forms rejects it client-side first — but the CRM must
    // never hear that bots exist even if that ever changes.
    if (field("website", 200) !== "") return new Response(null, { status: 204 });

    if (OWN_DOMAIN.test(field("company", LIMITS.company))) {
        console.error("[lead] CRM_SKIP_OWN_DOMAIN: company is our own domain");
        return new Response(null, { status: 422 });
    }

    const rejected = await rejectUnverified(body.turnstileToken);
    if (rejected) return new Response(null, { status: rejected });

    const page = field("page", 200);
    const lead: Lead = {
        form: FORM_SLUGS[page] ?? "",
        name: field("name", LIMITS.name),
        company: field("company", LIMITS.company),
        email: field("email", MAX_BODY_BYTES), // never truncated, see sendToCrm
        phone: field("phone", LIMITS.phone),
        message: field("message", LIMITS.message),
        // Undefined when there is none, and JSON.stringify then omits the key.
        attribution: parseAttribution(body.attribution),
    };

    await sendToCrm(lead);

    // 204 even when the CRM fails: the browser has already told the visitor the
    // mail went out. It also makes the browser count the lead in GA4 and Umami,
    // which is why the rejections above answer 4xx/5xx instead.
    return new Response(null, { status: 204 });
};
