# Insytech Landing Page

Este proyecto es una landing page desarrollada con [Astro](https://astro.build) para Insytech, una empresa especializada en soluciones de automatización, trazabilidad y visión computacional.

## 🚀 Estructura del Proyecto

Dentro de este proyecto, encontrarás las siguientes carpetas y archivos principales:

```text
/
├── public/
│   ├── favicon.svg
│   ├── images/
│   │   └── (imágenes utilizadas en el sitio)
├── src/
│   ├── assets/
│   │   └── (archivos estáticos como fuentes o íconos)
│   ├── components/
│   │   ├── elements/
│   │   ├── sections/
│   │   └── shared/
│   ├── layouts/
│   │   └── Layout.astro
│   ├── pages/
│   │   ├── index.astro
│   │   └── contact.astro
│   └── utils/
│       └── data.ts
└── package.json
```

Para más información sobre la estructura de un proyecto Astro, consulta la [documentación oficial](https://docs.astro.build/en/basics/project-structure/).

## 🧞 Comandos

Todos los comandos se ejecutan desde la raíz del proyecto, en una terminal:

| Comando                   | Acción                                           |
| :------------------------ | :----------------------------------------------- |
| `pnpm install`            | Instala las dependencias                         |
| `pnpm dev`                | Inicia el servidor de desarrollo en `localhost:4321` |
| `pnpm build`              | Construye el sitio para producción en `./dist/`  |
| `pnpm preview`            | Previsualiza el sitio construido localmente      |
| `pnpm lastmod`            | Regenera `src/data/page-lastmod.json` (fechas del sitemap) desde git |
| `pnpm test`               | Corre todas las pruebas (corre `pnpm build` antes) |
| `pnpm test:server`        | Prueba el servidor de producción contra `./dist/` (corre `pnpm build` antes) |
| `pnpm astro ...`          | Ejecuta comandos CLI como `astro add`, `astro check` |
| `pnpm astro -- --help`    | Obtén ayuda sobre el CLI de Astro                |

## 🚢 Despliegue (Docker en Dokploy)

Producción corre en el VPS de Insytech con Dokploy: una imagen Docker detrás de Traefik, que termina TLS.

- `@astrojs/node` en modo standalone. Todas las páginas se prerenderizan; solo `POST /api/lead/` y `POST /api/consent/` corren en el servidor.
- `server/server.mjs` es la entrada: aplica los 301 heredados (`LEGACY_REDIRECTS` en `server/routing.mjs`), la 308 de barra final, los headers de seguridad y la CSP. Después delega en el handler de Astro, que sirve los estáticos (`/_astro/*` inmutable un año) y la página 404.
- Variables:
  - `PUBLIC_GA_ID`: build arg, porque se incrusta en el HTML y es pública.
  - `PUBLIC_UMAMI_WEBSITE_ID`: build arg con el website ID de Umami (stats.insytech.mx). También es público. En Dokploy va en los build args de la app; vacío significa que no se carga el tracker.
  - `CRM_LEAD_URL` y `CRM_LEAD_KEY`: van en el runtime y se configuran en Dokploy, solo en la app de producción.
  - `TURNSTILE_SECRET_KEY`: secreto de Cloudflare Turnstile. También va en el runtime y solo en la app de producción. Con él, `/api/lead/` verifica cada envío antes de pasarlo al CRM. Si falta, los leads pasan sin verificar y el log muestra `TURNSTILE_UNCONFIGURED`.

`/api/lead/` no llama al CRM y registra una etiqueta fija en el log cuando el envío no pasa la verificación (`CRM_SKIP_UNVERIFIED`, 422), cuando Cloudflare no responde (`CRM_SKIP_VERIFY_UNAVAILABLE`, 503) o cuando la empresa es nuestro propio dominio (`CRM_SKIP_OWN_DOMAIN`, 422). El correo de Web3Forms sale en todos los casos; sin token de Turnstile, el asunto empieza con `[Sin verificar]`.

Si el visitante llegó por un anuncio o una campaña, el cuerpo que recibe el CRM lleva además un objeto `attribution` (ver «Origen del lead»). La ruta lo arma solo con las claves conocidas, descarta los valores inválidos sin rechazar el lead y nunca lo escribe en el log. El cuerpo de la petición admite hasta 20 KB.

```bash
docker build --build-arg PUBLIC_GA_ID=G-XXXXXXXXXX --build-arg PUBLIC_UMAMI_WEBSITE_ID=<uuid> -t insytech-landing .
docker run --rm -p 127.0.0.1:4321:4321 insytech-landing
```

**`<lastmod>` del sitemap.** La imagen se construye sin historia de git, así que la fecha de las páginas que no son del blog sale de `src/data/page-lastmod.json`, que está en el repo. Cuando cambies una página que no es del blog (o un post, que mueve `/blog/`), corre `pnpm lastmod` en un clon completo antes de hacer commit e incluye el JSON. Si se te olvida, `pnpm test` falla y lista las páginas desactualizadas. Los posts toman la fecha de su frontmatter.

## 📊 Analítica (GA4 y Umami)

GA4 y Umami miden en paralelo. Umami corre autoalojado en `https://stats.insytech.mx` (tracker `/insights.js`, `src/components/elements/UmamiAnalytics.astro`), sin cookies, y solo cuenta en `insytech.mx` (`data-domains`), así que localhost y las vistas previas no envían nada.

**Rechazo.** «Rechazar» en el aviso de cookies detiene GA4 y Umami en el acto, sin recargar, y en las visitas siguientes mientras el navegador conserve la decisión. Con Umami, el tracker llama a `window.umamiBeforeSend` (`data-before-send`) antes de cada envío y lo cancela mientras la decisión sea `rejected`; «Aceptar» lo reanuda. No usa `umami.disabled`, que es solo la marca de tráfico interno.

Eventos de Umami:

- `cta_click`: clic en un CTA principal, con `location` (`navbar`, `hero`, `cta_section`, `post_cta`...). Se marca con las props `umamiEvent`/`umamiLocation` de `BtnLink` o con `data-umami-event` en el enlace.
- `guide_read`: lectura de una guía del blog, una vez por vista: llegar al final del artículo (`trigger: end`) o clic en su CTA de cierre (`trigger: cta`), con el `slug` (`src/scripts/guideRead.ts`).
- `lead_submit`: solo cuando `/api/lead/` responde 2xx después de enviar el formulario (`FormBase.astro`), con `form_location`. El evento `generate_lead` de GA4 sigue la misma regla.
- `consent_accept` y `consent_reject`: clics en «Aceptar» y «Rechazar» del aviso de cookies (ver «Conteo del aviso»).

**Conteo del aviso.** El navegador manda a `/api/consent/` solo la decisión, y nuestro servidor agrega el evento a Umami con su propia identidad (`src/pages/api/consent.ts`). Ningún dato de la visita llega a Umami ni al log.

- Para leerlo: en Umami, sección Eventos, compara los totales de `consent_accept` y `consent_reject` en el periodo. Son clics, no personas: quien cambia de decisión suma en los dos. Quien ignora el aviso no suma nada.
- Como los manda el servidor, todos aparecen como un solo visitante artificial. Ignora su ubicación, su navegador y su página (`/`).
- El tráfico interno no se cuenta. Si Umami falla, ese clic se pierde y el log muestra `CONSENT_COUNT_FAILED`. Sin `PUBLIC_UMAMI_WEBSITE_ID` en el build no se manda nada.

**Tráfico interno.** Cada persona del equipo abre una vez `https://insytech.mx/?interno=1` en cada navegador (oficina, casa, celular). Eso marca el navegador para GA4 (`traffic_type=internal`, que descarta el filtro "Internal traffic") y pone `localStorage['umami.disabled'] = '1'`, la exclusión que documenta Umami. `/?interno=0` quita las dos marcas. localhost cuenta como interno en GA4. La bandera vive en `GoogleAnalytics.astro`, así que requiere `PUBLIC_GA_ID` en el build.

**Origen del lead.** Todas las páginas leen de la URL `gclid`, `gbraid`, `wbraid` y los cinco `utm_*` (`Attribution.astro`, `src/scripts/attribution.ts`) y los guardan en `localStorage['insytechAttribution']` con la página de entrada y la fecha del clic, durante 90 días.

- Un ID de clic nuevo reemplaza todo el registro. Una URL con solo `utm_*` no reemplaza un ID de clic vigente. Recargar el mismo clic conserva su fecha.
- El formulario agrega «Campaña» e «ID de clic» al correo y manda `attribution` a `/api/lead/`: los ocho parámetros más `landing_page` y `clicked_at`. Sin atribución, el correo y el lead no cambian.
- Si el visitante rechaza la medición, no se guarda ni se manda nada y se borra lo que hubiera.

Para probarlo: abre `/control/?gclid=PRUEBA&utm_campaign=prueba` y revisa esa clave en el navegador.

## 🌟 Características

- **Automatización y Control Industrial**: Soluciones para optimizar procesos.
- **Trazabilidad en Tiempo Real**: Monitoreo y auditoría sin puntos ciegos.
- **Visión Computacional**: Implementaciones avanzadas para sectores clave.

## 📞 Contacto

Para más información, visita nuestra página de contacto o escríbenos directamente.

## 👀 Más Información

Consulta nuestra [documentación interna](#) o explora el código fuente para aprender más sobre cómo está construido este proyecto.

## 🔐 Banner de cookies

Esta landing integra un aviso de cookies con persistencia de consentimiento:

- Persistencia: localStorage `cookieConsent` y cookie `cookie_consent` (1 año).
- Estados: `accepted` | `rejected`. `rejected` detiene GA4 y Umami, y borra el origen del lead guardado.
- Reapertura: cualquier elemento con `data-open-cookie-preferences` vuelve a mostrar el banner.

Para escuchar cambios de consentimiento en scripts propios:
```js
window.addEventListener("cookie-consent", (e) => {
  // e.detail === 'accepted' | 'rejected'
});
```
