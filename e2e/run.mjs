// End-to-end checks against the real app: throwaway Postgres, the real API and
// a production build, driven in Chromium at a small-iPhone size in a non-UTC
// timezone.
//
//   npm run e2e                 everything
//   npm run e2e -- drop swap    only tests whose name contains a word
//
// Playwright is not a project dependency (it's large and Render would install
// it on every deploy); it's resolved from NODE_PATH or a global install.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, chmodSync, chownSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tests from './tests.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(import.meta.url)('playwright');
const PG_PORT = 55432, API_PORT = 3999, WEB_PORT = 4173;
const API = `http://localhost:${API_PORT}`, WEB = `http://localhost:${WEB_PORT}`;
const children = [];
const isRoot = process.getuid?.() === 0;

function pgBin() {
  const base = '/usr/lib/postgresql';
  if (!existsSync(base)) return '';
  const v = readdirSync(base).sort((a, b) => b - a)[0];
  return `${base}/${v}/bin/`;
}
// Postgres refuses to run as root, so hand it to the postgres user there.
function pg(cmd, args) {
  const file = pgBin() + cmd;
  return isRoot
    ? execFileSync('runuser', ['-u', 'postgres', '--', file, ...args], { stdio: 'pipe', cwd: '/' })
    : execFileSync(file, args, { stdio: 'pipe', cwd: '/' });
}
async function waitFor(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`${url} did not come up`);
}
function start(cmd, args, opts) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  let log = '';
  p.stdout.on('data', d => { log += d; });
  p.stderr.on('data', d => { log += d; });
  p.log = () => log;
  children.push(p);
  return p;
}

const data = mkdtempSync(path.join(tmpdir(), 'hgw-e2e-'));
if (isRoot) {
  const id = n => Number(execFileSync('id', [n, 'postgres']).toString());
  chownSync(data, id('-u'), id('-g'));
}
chmodSync(data, 0o700);
const DB = path.join(data, 'db');

let failed = 0;
async function runTest(browser, name, fn) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true,
    timezoneId: 'Europe/London', serviceWorkers: 'block',
  });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  try {
    await fn({ page, context, API, WEB });
    if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${String(e.message).split('\n').slice(0, 6).join('\n        ')}`);
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name.replace(/\W+/g, '-') + '.png') }).catch(() => {});
  }
  await context.close();
}

try {
  pg('initdb', ['-D', DB, '-U', 'postgres', '-A', 'trust']);
  pg('pg_ctl', ['-D', DB, '-w', '-l', path.join(data, 'log'), '-o', `-p ${PG_PORT} -k ${data} -c listen_addresses=localhost`, 'start']);
  pg('createdb', ['-h', 'localhost', '-p', String(PG_PORT), '-U', 'postgres', 'hgw']);

  const env = { ...process.env, PGHOST: 'localhost', PGPORT: PG_PORT, PGUSER: 'postgres', PGDATABASE: 'hgw', JWT_SECRET: 'e2e', PORT: API_PORT };
  delete env.DATABASE_URL;
  const api = start('node', ['server.js'], { cwd: path.join(ROOT, 'api'), env });
  if (!process.env.SKIP_BUILD) {
    execFileSync('npx', ['vite', 'build', '--outDir', path.join(ROOT, 'dist')], { cwd: ROOT, env: { ...process.env, VITE_API_URL: API }, stdio: 'pipe' });
  }
  start('npx', ['vite', 'preview', '--port', WEB_PORT, '--strictPort'], { cwd: ROOT, env: process.env });
  await waitFor(`${API}/api/health`).catch(e => { console.error(api.log()); throw e; });
  await waitFor(WEB);

  const exe = '/opt/pw-browsers/chromium';
  const browser = await chromium.launch({ args: ['--no-sandbox'], ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}) })
    .catch(() => chromium.launch({ executablePath: exe, args: ['--no-sandbox'] }));

  const only = process.argv.slice(2).map(s => s.toLowerCase());
  const chosen = Object.entries(tests).filter(([n]) => !only.length || only.some(o => n.toLowerCase().includes(o)));
  // Each test has its own account and browser context, so they can overlap.
  const queue = [...chosen];
  const worker = async () => {
    for (let next; (next = queue.shift());) await runTest(browser, ...next);
  };
  await Promise.all(Array.from({ length: Number(process.env.WORKERS) || 6 }, worker));
  await browser.close();
  console.log(`\n${chosen.length - failed}/${chosen.length} passed`);
} finally {
  children.forEach(p => p.kill());
  try { pg('pg_ctl', ['-D', DB, '-m', 'immediate', 'stop']); } catch { /* never started */ }
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
