# Stats Insytech (Umami with Insytech branding)

https://stats.insytech.mx runs [Umami](https://github.com/umami-software/umami) (MIT) on the
Insytech VPS through Dokploy. Umami has no branding settings: the name, logo and icons are
compiled into the app. This folder builds Umami from its source at a pinned tag with a small
branding patch, so the UI says **Stats Insytech** and shows the Insytech logo.

Data, API, tracker (`/insights.js`), database schema and telemetry settings are the same as the
official image. The runtime scripts, Prisma schema/migrations and tracker files are byte-identical
to `ghcr.io/umami-software/umami:3.5.1` (checked with `sha256sum` when this was set up).

## Files

| Path | What it is |
|------|------------|
| `Dockerfile` | Upstream `Dockerfile` of the pinned tag, plus a `source` stage that clones the tag, checks the commit, applies `branding.patch`, runs `branding/rebrand-messages.mjs` and copies `branding/public/`. |
| `branding.patch` | Source changes (unified diff against the tag). |
| `branding/rebrand-messages.mjs` | Replaces "Umami" with "Stats Insytech" in the three UI messages that name the product (2FA texts), in every locale. |
| `branding/public/insytech/` | The landing's own logo files, cropped and resized: `mark.png` (cube symbol), `logo-light.png` and `logo-dark.png` (full horizontal logo). |
| `branding/public/` | Icons, `site.webmanifest` and `browserconfig.xml` that replace Umami's in `public/`. |
| `scripts/generate-branding.mjs` | Regenerates everything in `branding/public/` (except the manifest and browserconfig) from the landing's logo files with `sharp`. |
| `docker-compose.yml` | Production compose for Dokploy (same as the old raw compose, but builds this image). |

## What the patch changes

- `src/components/svg/Logo.tsx`: the Umami logo becomes the Insytech cube symbol (`/insytech/mark.png` inside an `<svg>`, so every `<Icon>` keeps its size). It is used by the sidebar of every view (main, website detail, settings, admin, teams), the mobile nav and share pages.
- `src/components/svg/InsytechLogo.tsx` (new) and `src/components/svg/index.ts`: the full horizontal logo, light file on the light theme and dark file on the dark theme.
- `src/app/global.css`: hides the logo variant that does not match `<html data-theme>`.
- Page titles (`src/app/layout.tsx`, `src/app/(main)/**/layout.tsx`): `… | Umami` becomes `… | Stats Insytech`.
- Login and two-factor pages: the full Insytech logo and the heading `Stats Insytech`.
- Sidebar (`SideNav.tsx`) and mobile nav (`MobileNav.tsx`): the cube symbol and `Stats Insytech`.
- Share pages (`ShareBranding.tsx`): the default name and link become `Stats Insytech` and https://insytech.mx (white-label settings still win).
- Settings → Preferences → Version: shows `Powered by Umami <version>` (attribution).
- `src/app/layout.tsx`: mask-icon and Windows tile colour use the Insytech blue `#035eb6`.

`branding/public/` adds `insytech/` and replaces `favicon.ico`, `favicon-16x16.png`,
`favicon-32x32.png`, `apple-touch-icon.png`, `android-chrome-192x192.png`,
`android-chrome-512x512.png`, `mstile-150x150.png`, `safari-pinned-tab.svg`, `site.webmanifest`
(name `Stats Insytech`) and `browserconfig.xml`.

Not changed on purpose: code identifiers, env vars, API routes, localStorage keys, the OpenAPI
title, the 2FA issuer (`Umami`, it is stored in users' authenticator apps), the "new version of
Umami" notice and the "Umami tracking script" setup hint (they refer to Umami itself), the
tracker and every server-side behaviour.

## Build and test locally

```sh
docker build -t umami-insytech:test infra/umami
```

Run it with a throwaway Postgres on a private network, publish Umami on `127.0.0.1` only, and
log in with the default `admin` / `umami` of that throwaway database. Never expose such an
instance to the internet.

## Regenerate the icons

The sources are the same files the landing Navbar uses: `public/images/Versiones de logotipo-01.webp`
(light theme, dark text) and `public/images/Insytech-logo-dark.webp` (dark theme, white text).
The script only crops, trims and resizes them, so the colours are the original pixels. The cube
symbol is cut from the 5028px light file (columns 0–1500, before the wordmark). If the landing
logo changes, run from the repository root:

```sh
node infra/umami/scripts/generate-branding.mjs
```

`safari-pinned-tab.svg` must be a single colour, so it is a silhouette traced from the symbol's
alpha channel on a 128px grid (one path of pixel rows), not the original artwork.

## Bump Umami to a new version

1. Read the new tag's `Dockerfile` upstream and compare it with this one. Copy any change in
   the upstream stages (`deps`, `builder`, `runner`: Node image, pnpm and Prisma versions,
   install steps, CMD). Keep every upstream `COPY` that reads the build context as
   `COPY --from=source /src/...`.
2. Update `UMAMI_VERSION` and `UMAMI_COMMIT` (`git ls-remote https://github.com/umami-software/umami refs/tags/vX.Y.Z`;
   for annotated tags use the `^{}` line). Update the version in the `image:` tag of
   `docker-compose.yml`.
3. Rebase the patch on the new tag:
   ```sh
   git clone --depth 1 --branch vX.Y.Z https://github.com/umami-software/umami /tmp/umami-bump
   cd /tmp/umami-bump
   git apply --3way /path/to/insytech-landing/infra/umami/branding.patch   # fix conflicts if any
   grep -rnE ">\s*umami\s*<|'umami'|Umami'|<Logo" src --include=*.tsx | grep -v test   # new places?
   grep -n "Umami" public/intl/messages/en-US.json   # new product-name messages? add their keys to rebrand-messages.mjs
   git diff > /path/to/insytech-landing/infra/umami/branding.patch
   ```
   Also check that the new tag's `public/` has no new icon files and that
   `site.webmanifest`/`browserconfig.xml` did not gain fields.
4. Build locally, run the throwaway test (login page, dashboard in light and dark theme,
   `/insights.js` returns JavaScript, `/api/heartbeat` returns 200), then merge to `main`.
   Dokploy rebuilds from `main`. Umami runs its own database migrations on start.
5. Before a major version bump, take a database backup first (see the backups task).

## Deployment (Dokploy)

Dokploy compose "Umami" (appName `umami-2bgur5`), source GitHub `insytech/insytech-landing`,
branch `main`, compose path `infra/umami/docker-compose.yml`. Dokploy runs
`docker compose -p umami-2bgur5 … up -d --build`, so the build context is this folder.
Secrets stay in the Dokploy environment tab.

The database volume is pinned with `name: umami-2bgur5_umami-db-data`, the exact volume the
earlier raw compose created (`<project>_<volume key>`), so the switch reuses the existing data.

Rollback: set the Dokploy compose back to the raw compose that uses
`image: ghcr.io/umami-software/umami:3.5.1` (same file without `build`/`pull_policy`) and
redeploy. The database and its volume are not touched by either change.
