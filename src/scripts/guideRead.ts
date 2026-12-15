import { track } from "./umami";

// guide_read: una lectura de guía del blog es llegar al final del artículo
// (después de la última sección o de las preguntas frecuentes) o hacer clic en el
// CTA de cierre (PostCTA). Se envía una sola vez por vista de página, con el
// disparador que llegó primero: trigger=end | cta y el slug del post.
export function initGuideRead(): void {
    const end = document.querySelector<HTMLElement>("[data-guide-end]");
    const slug = end?.dataset.guideSlug;
    if (!end || !slug) return;

    let sent = false;
    let observer: IntersectionObserver | undefined;
    const send = (trigger: "end" | "cta") => {
        if (sent) return;
        sent = true;
        observer?.disconnect();
        track("guide_read", { trigger, slug });
    };

    if ("IntersectionObserver" in window) {
        observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) send("end");
        });
        observer.observe(end);
    }

    document
        .querySelector("[data-post-cta]")
        ?.addEventListener("click", (event) => {
            const target = event.target as Element | null;
            if (target?.closest("a[href]")) send("cta");
        });
}
