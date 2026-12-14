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

- `@astrojs/node` en modo standalone. Todas las páginas se prerenderizan; solo `POST /api/lead/` corre en el servidor.
- `server/server.mjs` es la entrada: aplica los 301 heredados (`LEGACY_REDIRECTS` en `server/routing.mjs`), la 308 de barra final, los headers de seguridad y la CSP. Después delega en el handler de Astro, que sirve los estáticos (`/_astro/*` inmutable un año) y la página 404.
- Variables:
  - `PUBLIC_GA_ID`: build arg, porque se incrusta en el HTML y es pública.
  - `CRM_LEAD_URL` y `CRM_LEAD_KEY`: van en el runtime y se configuran en Dokploy, solo en la app de producción.

```bash
docker build --build-arg PUBLIC_GA_ID=G-XXXXXXXXXX -t insytech-landing .
docker run --rm -p 127.0.0.1:4321:4321 insytech-landing
```

**`<lastmod>` del sitemap.** La imagen se construye sin historia de git, así que la fecha de las páginas que no son del blog sale de `src/data/page-lastmod.json`, que está en el repo. Cuando cambies una página que no es del blog (o un post, que mueve `/blog/`), corre `pnpm lastmod` en un clon completo antes de hacer commit e incluye el JSON. Si se te olvida, `pnpm test` falla y lista las páginas desactualizadas. Los posts toman la fecha de su frontmatter.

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
- Estados: `accepted` | `rejected`.
- Reapertura: cualquier elemento con `data-open-cookie-preferences` vuelve a mostrar el banner.

Para escuchar cambios de consentimiento en scripts propios:
```js
window.addEventListener("cookie-consent", (e) => {
  // e.detail === 'accepted' | 'rejected'
});
```
