// Cloudflare Turnstile en el formulario de contacto. Es un filtro, no una
// barrera: si el script no carga, falla o tarda, waitForToken() termina sin
// token y el formulario envía el correo de todos modos.
const SCRIPT_URL =
    "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
// Llaves PÚBLICAS. La de producción solo acepta insytech.mx; en desarrollo se
// usa la de prueba de Cloudflare, que siempre aprueba.
const SITE_KEY = import.meta.env.DEV
    ? "1x00000000000000000000AA"
    : "0x4AAAAAAG7vZojqaAcNIlUh";
const TOKEN_WAIT_MS = 8000;

interface TurnstileApi {
    render(container: HTMLElement, options: Record<string, unknown>): string | undefined;
    reset(widgetId: string): void;
}

declare global {
    interface Window {
        turnstile?: TurnstileApi;
    }
}

type TurnstileState =
    | { status: "pending" }
    | { status: "verified"; token: string }
    // Turnstile muestra un reto que el visitante debe completar.
    | { status: "challenge" }
    | { status: "failed" };

export function createTurnstile(container: HTMLElement) {
    let state: TurnstileState = { status: "pending" };
    let started = false;
    let widgetId: string | undefined;
    let onSettled: (() => void) | undefined;

    function update(next: TurnstileState) {
        state = next;
        if (next.status !== "pending") onSettled?.();
    }

    function render() {
        try {
            widgetId = window.turnstile?.render(container, {
                sitekey: SITE_KEY,
                action: "contact",
                appearance: "interaction-only",
                language: "es",
                theme: "auto",
                // Sin el <input> oculto: el token se lee del callback.
                "response-field": false,
                callback: (token: string) => update({ status: "verified", token }),
                "expired-callback": () => update({ status: "pending" }),
                "before-interactive-callback": () => {
                    container.classList.add("mb-4");
                    update({ status: "challenge" });
                },
                // Puede llegar después de callback: no debe borrar el token.
                "after-interactive-callback": () => {
                    if (state.status === "challenge") update({ status: "pending" });
                },
                "timeout-callback": () => update({ status: "pending" }),
                "unsupported-callback": () => update({ status: "failed" }),
                // Turnstile reintenta solo; si se recupera, llega callback.
                "error-callback": () => {
                    update({ status: "failed" });
                    return true;
                },
            });
            if (!widgetId) update({ status: "failed" });
        } catch {
            update({ status: "failed" });
        }
    }

    /** Carga el script y muestra el widget. Solo actúa la primera vez. */
    function start() {
        if (started) return;
        started = true;
        const script = document.createElement("script");
        script.src = SCRIPT_URL;
        script.async = true;
        script.addEventListener("load", render);
        script.addEventListener("error", () => update({ status: "failed" }));
        document.head.append(script);
    }

    /** Espera a que haya token, reto o error, con un tope de TOKEN_WAIT_MS. */
    function waitForToken(): Promise<TurnstileState> {
        start();
        if (state.status !== "pending") return Promise.resolve(state);
        return new Promise((resolve) => {
            const settle = () => {
                clearTimeout(timer);
                onSettled = undefined;
                resolve(state);
            };
            const timer = setTimeout(settle, TOKEN_WAIT_MS);
            onSettled = settle;
        });
    }

    /** Pide un token nuevo: cada uno sirve para un solo envío. */
    function reset() {
        if (!widgetId) return;
        update({ status: "pending" });
        try {
            window.turnstile?.reset(widgetId);
        } catch {
            update({ status: "failed" });
        }
    }

    return { start, waitForToken, reset };
}
