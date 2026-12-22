import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY = new URL('../../dist/server/entry.mjs', import.meta.url);

const freePort = () =>
    new Promise((resolve, reject) => {
        const probe = createServer().once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });

/**
 * Starts server/server.mjs on a free port and waits until it answers.
 * @param {{ env?: Record<string, string>, nodeArgs?: string[] }} options
 */
export async function startServer({ env: extraEnv = {}, nodeArgs = [] } = {}) {
    assert.ok(existsSync(ENTRY), 'dist/server/entry.mjs is missing: run `pnpm build` first');

    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1' };
    // Never reach a real CRM or siteverify from a test: lead.ts documents that
    // without the CRM vars it logs CRM_SKIP_UNCONFIGURED and still answers 204.
    delete env.CRM_LEAD_URL;
    delete env.CRM_LEAD_KEY;
    delete env.TURNSTILE_SECRET_KEY;
    Object.assign(env, extraEnv);

    let output = '';
    const child = spawn(process.execPath, [...nodeArgs, 'server/server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));

    const stop = async () => {
        if (child.exitCode !== null) return;
        const exited = new Promise((resolve) => child.once('exit', resolve));
        child.kill('SIGTERM');
        await exited;
    };

    const deadline = Date.now() + 10_000;
    while (true) {
        assert.equal(child.exitCode, null, `server/server.mjs exited early:\n${output}`);
        try {
            await fetch(`${base}/robots.txt`);
            return { base, output: () => output, stop };
        } catch {
            if (Date.now() >= deadline) {
                await stop();
                assert.fail(`server/server.mjs did not start within 10s:\n${output}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
    }
}
