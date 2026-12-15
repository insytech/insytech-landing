// Runs in the Dockerfile's `source` stage against the Umami checkout:
//   node rebrand-messages.mjs /src/public/intl/messages
//
// Replaces the product name "Umami" with "Stats Insytech" in the UI messages that
// name the product, in every locale. Messages about Umami itself (the "new version
// of Umami" notice and the "Umami tracking script" setup hint) keep the name.
// Fails if a key disappears from en-US, so a version bump cannot skip it silently.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KEYS = [
  'two-factor-backup-file-title',
  'two-factor-setup-required-description',
  'two-factor-admin-global-description',
];

const dir = process.argv[2];
let changed = 0;
for (const file of readdirSync(dir).filter(f => f.endsWith('.json'))) {
  const path = join(dir, file);
  const raw = readFileSync(path, 'utf8');
  const json = JSON.parse(raw);
  for (const key of KEYS) {
    const found = findKey(json, key);
    if (!found) {
      if (file === 'en-US.json') throw new Error(`${key} missing from en-US.json`);
      continue;
    }
    const [obj, k] = found;
    const next = obj[k].replaceAll('Umami', 'Stats Insytech');
    if (next !== obj[k]) {
      obj[k] = next;
      changed++;
    }
  }
  const out = `${JSON.stringify(json, null, 2)}\n`;
  if (out !== raw) writeFileSync(path, out);
}
console.log(`rebrand-messages: ${changed} strings changed`);

function findKey(node, key) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node[key] === 'string') return [node, key];
  for (const value of Object.values(node)) {
    const hit = findKey(value, key);
    if (hit) return hit;
  }
  return null;
}
