// De qué anuncio o campaña llegó el visitante. Attribution.astro lo guarda al
// entrar, FormBase.astro lo manda con el formulario y /api/lead/ lo vuelve a
// validar con parseAttribution: importar este módulo no ejecuta nada.
const STORAGE_KEY = "insytechAttribution";
// Google no acepta conversiones de clics con más de 90 días.
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const CLICK_ID_KEYS = ["gclid", "gbraid", "wbraid"] as const;
const UTM_KEYS = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
] as const;
const CLICK_ID = /^[A-Za-z0-9_-]{1,512}$/;
const MAX_TEXT_CHARS = 200;

type AttributionKey =
    | (typeof CLICK_ID_KEYS)[number]
    | (typeof UTM_KEYS)[number]
    | "landing_page"
    | "clicked_at";

export type Attribution = Partial<Record<AttributionKey, string>>;

const cleanText = (value: string) =>
    value
        .replace(/\p{Cc}/gu, "")
        .trim()
        .slice(0, MAX_TEXT_CHARS)
        // El corte puede partir un emoji, y medio emoji es JSON inválido para el CRM.
        .replace(/\p{Cs}/gu, "")
        .trim();

// Solo el formato de toISOString(), el que escribe este módulo.
function isIsoDate(value: string): boolean {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

/**
 * Arma la atribución solo con las claves conocidas. Un valor inválido se
 * descarta sin afectar al resto; sin ID de clic ni utm no hay atribución.
 */
export function parseAttribution(raw: unknown): Attribution | undefined {
    if (typeof raw !== "object" || raw === null) return undefined;
    const values = raw as Record<string, unknown>;
    const text = (key: AttributionKey) => {
        const value = values[key];
        return typeof value === "string" ? value : "";
    };

    const attribution: Attribution = {};
    for (const key of CLICK_ID_KEYS) {
        if (CLICK_ID.test(text(key))) attribution[key] = text(key);
    }
    for (const key of UTM_KEYS) {
        const value = cleanText(text(key));
        if (value) attribution[key] = value;
    }
    if (Object.keys(attribution).length === 0) return undefined;

    const landingPage = text("landing_page");
    if (landingPage.startsWith("/") && landingPage.length <= MAX_TEXT_CHARS)
        attribution.landing_page = landingPage;
    const clickedAt = text("clicked_at");
    if (isIsoDate(clickedAt)) attribution.clicked_at = clickedAt;
    return attribution;
}

/** Los campos del correo; sin atribución no agrega ninguno. */
export function mailFields(attribution: Attribution = {}): Record<string, string> {
    const campaign = UTM_KEYS.map((key) => attribution[key])
        .filter(Boolean)
        .join(" / ");
    const clickIds = CLICK_ID_KEYS.filter((key) => attribution[key])
        .map((key) => `${key}: ${attribution[key]}`)
        .join(", ");
    return {
        ...(campaign && { Campaña: campaign }),
        ...(clickIds && { "ID de clic": clickIds }),
    };
}

// Respaldo cuando no se puede escribir en localStorage: dura lo que la página.
let pageRecord: Attribution | undefined;

// La misma lectura que GoogleAnalytics.astro, pero la cookie también cuenta
// cuando localStorage lanza: ahí es donde CookieConsent.astro deja la decisión.
// UmamiAnalytics.astro incrusta el código de esta función en cada página: no
// puede usar nada de fuera de ella, salvo las API del navegador.
export function isRejected(): boolean {
    let consent: string | null = null;
    try {
        consent = localStorage.getItem("cookieConsent");
    } catch {}
    if (consent) return consent === "rejected";
    return /(?:^|; )cookie_consent=rejected(?:;|$)/.test(document.cookie);
}

function clearRecord(): void {
    pageRecord = undefined;
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch {}
}

function saveRecord(record: Attribution): void {
    clearRecord();
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch {
        pageRecord = record;
    }
}

/** El registro vigente. Si está vencido o dañado, lo borra. */
function readRecord(): Attribution | undefined {
    let record = pageRecord;
    if (!record) {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw === null) return undefined;
            record = parseAttribution(JSON.parse(raw));
        } catch {}
    }
    // Sin fecha la resta da NaN y el registro cuenta como dañado.
    const age = Date.now() - Date.parse(record?.clicked_at ?? "");
    if (age <= MAX_AGE_MS) return record;
    clearRecord();
    return undefined;
}

const hasClickId = (record: Attribution) =>
    CLICK_ID_KEYS.some((key) => record[key]);

function capture(): void {
    if (isRejected()) return clearRecord();

    const previous = readRecord();
    const next = parseAttribution({
        ...Object.fromEntries(new URLSearchParams(window.location.search)),
        landing_page: window.location.pathname,
        clicked_at: new Date().toISOString(),
    });
    if (!next) return;

    if (previous && hasClickId(previous)) {
        // Un enlace con solo utm no borra el clic de un anuncio.
        if (!hasClickId(next)) return;
        // Recargar la página no es otro clic.
        if (CLICK_ID_KEYS.every((key) => next[key] === previous[key]))
            next.clicked_at = previous.clicked_at;
    }
    saveRecord(next);
}

/** Captura la URL actual y obedece las decisiones del aviso de cookies. */
export function initAttribution(): void {
    capture();
    window.addEventListener("cookie-consent", (event) => {
        const decision = (event as CustomEvent<string>).detail;
        if (decision === "rejected") clearRecord();
        else if (decision === "accepted") capture();
    });
}

/** Lo que se manda con el formulario, o undefined si no hay nada que mandar. */
export function currentAttribution(): Attribution | undefined {
    if (!isRejected()) return readRecord();
    clearRecord();
    return undefined;
}
