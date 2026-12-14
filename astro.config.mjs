// @ts-check
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import node from '@astrojs/node';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mapa slug -> fecha para el <lastmod> del sitemap, solo de los posts del blog.
// Se lee el frontmatter a mano (sin dependencia YAML) porque únicamente nos
// interesan dos líneas: `pubDate:` y `updatedDate:`. El resto del contenido
// no tiene una fecha honesta por página (no editamos esas rutas con esa
// disciplina), así que no se les inventa un lastmod de build.
const blogDir = fileURLToPath(new URL('./src/content/blog', import.meta.url));
const blogLastmod = new Map();
for (const file of fs.readdirSync(blogDir)) {
    if (!file.endsWith('.md')) continue;
    const slug = path.basename(file, '.md');
    const raw = fs.readFileSync(path.join(blogDir, file), 'utf-8');
    const frontmatter = raw.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    const pubDate = frontmatter.match(/^pubDate:\s*(.+)$/m)?.[1]?.trim();
    const updatedDate = frontmatter.match(/^updatedDate:\s*(.+)$/m)?.[1]?.trim();
    // YAML admite la fecha entre comillas; sin quitarlas, new Date() da Invalid Date
    // y toISOString() tumba el build.
    const date = (updatedDate ?? pubDate)?.replace(/^['"]|['"]$/g, '');
    if (date) blogLastmod.set(slug, new Date(date).toISOString());
}

// Para las páginas que no son del blog, la fecha es la del último commit que
// tocó su contenido. La calcula `pnpm lastmod` (scripts/page-lastmod.mjs) desde
// git y la deja en src/data/page-lastmod.json, porque el build de Docker no tiene
// historia de git. Una página sin entrada se queda sin lastmod: nunca se inventa
// una fecha. `pnpm test` falla si el manifiesto no está al día.
/** @type {Map<string, string>} */
const pageLastmod = new Map(
    Object.entries(JSON.parse(fs.readFileSync(new URL('./src/data/page-lastmod.json', import.meta.url), 'utf-8'))),
);

// https://astro.build/config
export default defineConfig({
    site: 'https://insytech.mx',
    output: 'static',
    // Una sola URL canónica por página: /software (sin barra) redirige 308 a /software/.
    // Antes ambas devolvían 200 y GSC las indexaba por separado, partiendo las señales.
    trailingSlash: 'always',
    // Standalone: el build deja dist/server/entry.mjs, que server/server.mjs
    // importa sin arrancarlo para poner delante los 301 heredados, la 308 de
    // barra final y los headers de seguridad (ver server/routing.mjs).
    adapter: node({ mode: 'standalone' }),
    // Traefik termina TLS y reenvía HTTP con X-Forwarded-Proto/Host. Desde Astro 7.5
    // esos headers solo se respetan para los dominios listados aquí; sin esto la
    // petición se ve como http:// y el chequeo de Origin de /api/lead/ responde 403
    // a todos los leads reales (lo cubre tests/server.test.mjs).
    security: {
        allowedDomains: [{ protocol: 'https', hostname: 'insytech.mx' }],
    },
    vite: {
        plugins: [tailwindcss()],
        // Estas dependencias las montan islas que Vite solo descubre al navegar
        // (Silk, MagicBento, la escena de /vision). Al descubrirlas re-optimiza y
        // cambia el hash de `?v=`, y las peticiones en vuelo responden
        // "504 Outdated Optimize Dep". Declarándolas se pre-empaquetan al
        // arrancar. Solo afecta a dev: el build ya empaqueta todo por adelantado.
        optimizeDeps: {
            include: [
                '@react-three/fiber',
                'three',
                'gsap',
                'gsap/ScrollTrigger',
                'framer-motion',
            ],
        },
    },
    integrations: [
        react(),
        sitemap({
            // Los posts toman la fecha de su frontmatter y el resto de las
            // páginas la del último commit de su contenido (ver pageLastmod y
            // src/data/page-lastmod.json).
            // Nunca la fecha del build, que engañaría a los crawlers haciéndoles
            // creer que todo cambió en cada deploy.
            serialize(item) {
                const match = item.url.match(/\/blog\/([^/]+)\/$/);
                const slug = match?.[1];
                const lastmod = slug
                    ? blogLastmod.get(slug)
                    : pageLastmod.get(new URL(item.url).pathname);
                return lastmod ? { ...item, lastmod } : item;
            },
        }),
    ],
});