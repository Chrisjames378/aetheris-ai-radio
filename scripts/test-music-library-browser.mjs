import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chromium = process.env.CHROMIUM_BIN || 'chromium';
const tempDir = await mkdtemp(path.join(tmpdir(), 'aetheris-library-test-'));
const bundlePath = path.join(tempDir, 'musicLibrary.test.js');
const backupBundlePath = path.join(tempDir, 'musicLibraryBackup.test.js');
const zipBundlePath = path.join(tempDir, 'fflate.test.js');
const htmlPath = path.join(projectRoot, 'tests/music-library-browser.html');
const profileDir = path.join(tempDir, 'chromium-profile');
const integrationProfileDir = path.join(tempDir, 'chromium-integration-profile');
let server;

async function launchBrowser(url, selectedProfileDir = profileDir) {
  const child = spawn(chromium, [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-extensions',
    '--autoplay-policy=no-user-gesture-required',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${selectedProfileDir}`,
    url,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  let debugPort;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) debugPort = Number(match[1]);
  });
  const deadline = Date.now() + 15_000;
  while (!debugPort && Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Chromium exited before DevTools started (${child.exitCode}): ${stderr}`);
    await sleep(50);
  }
  if (!debugPort) {
    child.kill('SIGKILL');
    throw new Error(`Timed out waiting for Chromium DevTools: ${stderr.slice(-4000)}`);
  }
  return { child, debugPort };
}

async function runBrowser(url, options = {}) {
  const { child, debugPort } = await launchBrowser(url, options.profileDir ?? profileDir);
  let socket;
  try {
    let target;
    const targetDeadline = Date.now() + 10_000;
    while (!target && Date.now() < targetDeadline) {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`).catch(() => null);
      if (response?.ok) {
        const targets = await response.json();
        target = targets.find((candidate) => candidate.type === 'page' && candidate.url.includes('/tests/music-library-browser.html'));
      }
      if (!target) await sleep(100);
    }
    if (!target?.webSocketDebuggerUrl) throw new Error('Chromium did not expose the test page through DevTools.');

    socket = new WebSocket(target.webSocketDebuggerUrl, { origin: `http://127.0.0.1:${debugPort}` });
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    let nextId = 0;
    const pending = new Map();
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (!message.id) return;
      const callbacks = pending.get(message.id);
      if (!callbacks) return;
      pending.delete(message.id);
      if (message.error) callbacks.reject(new Error(message.error.message));
      else callbacks.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    await send('Runtime.enable');

    const deadline = Date.now() + 15_000;
    let output = '';
    while (Date.now() < deadline) {
      const result = await send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
      output = String(result.result?.value ?? '');
      if (output.includes('MUSIC_LIBRARY_TESTS_PASSED:')) {
        console.log(output.trim().replace(/\s+/g, ' '));
        return;
      }
      if (output.includes('MUSIC_LIBRARY_TESTS_FAILED:')) throw new Error(output.trim());
      await sleep(100);
    }
    throw new Error(`Browser test timed out; page text was: ${output || '(empty)'}`);
  } finally {
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2_000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
}

try {
  process.chdir(projectRoot);
  await build({ entryPoints: [path.join(projectRoot, 'src/lib/musicLibrary.ts')], outfile: bundlePath, bundle: true, format: 'esm', platform: 'browser' });
  await build({ entryPoints: [path.join(projectRoot, 'src/lib/musicLibraryBackup.ts')], outfile: backupBundlePath, bundle: true, format: 'esm', platform: 'browser' });
  await build({ entryPoints: [path.join(projectRoot, 'node_modules/fflate/esm/browser.js')], outfile: zipBundlePath, bundle: true, format: 'esm', platform: 'browser' });
  const html = await readFile(htmlPath);
  server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname;
      if (pathname === '/tests/music-library-browser.html') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(html);
      } else if (pathname === '/musicLibrary.test.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(await readFile(bundlePath));
      } else if (pathname === '/musicLibraryBackup.test.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(await readFile(backupBundlePath));
      } else if (pathname === '/fflate.test.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        response.end(await readFile(zipBundlePath));
      } else {
        response.writeHead(404);
        response.end('Not found');
      }
    } catch (error) {
      response.writeHead(500);
      response.end(error instanceof Error ? error.message : 'Test server error');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to an HTTP port.');
  const baseUrl = `http://127.0.0.1:${address.port}/tests/music-library-browser.html`;
  await runBrowser(`${baseUrl}?phase=write`);
  await runBrowser(`${baseUrl}?phase=reload`);
  await runBrowser(`${baseUrl}?phase=backup`);
  await runBrowser(`${baseUrl}?phase=integration`, { profileDir: integrationProfileDir });
  console.log('IndexedDB persistence, backup/restore, and synthetic Creator workflow tests passed across separate Chromium processes.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await rm(tempDir, { recursive: true, force: true });
}
