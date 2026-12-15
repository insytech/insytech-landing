// Generates the Insytech branding assets that replace Umami's logo and icons.
//
// Run from the repository root (uses the landing's `sharp` dependency):
//   node infra/umami/scripts/generate-branding.mjs
//
// Sources are the landing's own logo files, copied pixel for pixel (only cropped,
// trimmed and resized; colours untouched). The landing Navbar uses the same pair:
//   public/images/Versiones de logotipo-01.webp  light theme (dark "INSYTECH" text)
//   public/images/Insytech-logo-dark.webp        dark theme  (white "INSYTECH" text)
//
// Output (committed; the Dockerfile copies branding/public/ over Umami's public/):
//   insytech/mark.png         the cube symbol only (256px tall), sidebar/nav/share logo
//   insytech/logo-light.png   full horizontal logo for the light theme (login page)
//   insytech/logo-dark.png    full horizontal logo for the dark theme (login page)
//   favicon.ico, favicon-16x16.png, favicon-32x32.png, apple-touch-icon.png,
//   android-chrome-192x192.png, android-chrome-512x512.png, mstile-150x150.png
//                             the symbol on a square canvas
//   safari-pinned-tab.svg     single-colour silhouette traced from the symbol's alpha
//                             (Safari mask icons must be one colour)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');
const publicDir = join(here, '..', 'branding', 'public');
const logoDir = join(publicDir, 'insytech');
mkdirSync(logoDir, { recursive: true });

const LIGHT_SRC = join(repoRoot, 'public', 'images', 'Versiones de logotipo-01.webp');
const DARK_SRC = join(repoRoot, 'public', 'images', 'Insytech-logo-dark.webp');
// Columns 0..1500 of the 5028px light logo hold the symbol; the "I" of the
// wordmark starts at x=1660. trim() then removes the transparent margins.
const MARK_REGION = { left: 0, top: 0, width: 1500, height: 1134 };

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };

const trimmed = input => sharp(input).ensureAlpha().trim({ threshold: 1 }).png().toBuffer();

const mark = await trimmed(await sharp(LIGHT_SRC).extract(MARK_REGION).png().toBuffer());
const logoLight = await trimmed(LIGHT_SRC);
const logoDark = await trimmed(DARK_SRC);

const toHeight = (buf, height) =>
  sharp(buf).resize({ height, kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toBuffer();

async function icon(size, { padding = 0, background = CLEAR } = {}) {
  const inner = Math.round(size * (1 - 2 * padding));
  const art = await sharp(mark)
    .resize(inner, inner, { fit: 'contain', background: CLEAR, kernel: 'lanczos3' })
    .png()
    .toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: art, gravity: 'center' }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

// ICO container holding PNG images (supported by every current browser).
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map(i => i.data)]);
}

// Run-length trace of the symbol's alpha channel on a 128px grid -> one SVG path.
async function silhouette(grid = 128) {
  const { data, info } = await sharp(mark)
    .resize(grid, grid, { fit: 'contain', background: CLEAR })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let d = '';
  for (let y = 0; y < info.height; y++) {
    let start = -1;
    for (let x = 0; x <= info.width; x++) {
      const on = x < info.width && data[(y * info.width + x) * 4 + 3] >= 128;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        d += `M${start} ${y}h${x - start}v1h${start - x}z`;
        start = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${grid} ${grid}"><path d="${d}"/></svg>\n`;
}

const files = {
  'insytech/mark.png': await toHeight(mark, 256),
  'insytech/logo-light.png': await toHeight(logoLight, 256),
  'insytech/logo-dark.png': await toHeight(logoDark, 256),
  'favicon-16x16.png': await icon(16),
  'favicon-32x32.png': await icon(32),
  'android-chrome-192x192.png': await icon(192, { padding: 0.08 }),
  'android-chrome-512x512.png': await icon(512, { padding: 0.08 }),
  // iOS ignores transparency: give it a white tile with breathing room.
  'apple-touch-icon.png': await icon(180, { padding: 0.12, background: WHITE }),
  'mstile-150x150.png': await icon(150, { padding: 0.2 }),
};
files['favicon.ico'] = ico([
  { size: 16, data: files['favicon-16x16.png'] },
  { size: 32, data: files['favicon-32x32.png'] },
  { size: 48, data: await icon(48) },
]);
files['safari-pinned-tab.svg'] = await silhouette();

for (const [name, data] of Object.entries(files)) writeFileSync(join(publicDir, name), data);
for (const name of ['insytech/mark.png', 'insytech/logo-light.png', 'insytech/logo-dark.png']) {
  const { width, height } = await sharp(files[name]).metadata();
  console.log(`${name} ${width}x${height}`);
}
console.log(`wrote ${Object.keys(files).length} files to ${publicDir}`);
