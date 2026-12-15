// Eventos propios de Umami. window.umami lo define el tracker
// (UmamiAnalytics.astro); si no cargó (sin PUBLIC_UMAMI_WEBSITE_ID, bloqueado por
// el navegador o fuera de insytech.mx) cada llamada es un no-op.
type UmamiData = Record<string, string | number | boolean>;

declare global {
    interface Window {
        umami?: { track: (event: string, data?: UmamiData) => unknown };
    }
}

export function track(event: string, data?: UmamiData): void {
    try {
        window.umami?.track(event, data);
    } catch {
        // La analítica nunca debe romper la página.
    }
}
