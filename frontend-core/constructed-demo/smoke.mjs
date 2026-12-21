import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const frontend = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(frontend);
const artifact = path.join(root, 'demo/Explain-It-Twice.html');
const html = await readFile(artifact, 'utf8');
assert(!/\b(?:src|href)\s*=\s*["'](?:https?:|\/|\.\/)/iu.test(html), 'External or relative asset reference');
assert(!/<script[^>]+(?:src=|type=["']module)/iu.test(html), 'Requires an external script or file module');
assert(!/sourceMappingURL|NEXT_PUBLIC_|SUPABASE|LIVEKIT|VERCEL|process\.env/iu.test(html), 'Application configuration leaked into demo');
const script = html.match(/<script>([\s\S]*)<\/script>/u)?.[1];
assert(script, 'Missing inline script');
assert(html.includes(`sha256-${createHash('sha256').update(script).digest('base64')}`), 'CSP script hash mismatch');

// Compare locally without ever printing configuration values.
assert(!/(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|sb_secret_[A-Za-z0-9_-]{16,}|sk_live_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/u.test(html), 'Secret-shaped credential appeared in the bundle');
let checkedValues = 0;
for (const directory of [root, frontend]) {
  for (const name of await readdir(directory)) {
    if (!/^\.env(?:\..+)?$/u.test(name) || /example|template|sample/iu.test(name)) continue;
    const source = await readFile(path.join(directory, name), 'utf8');
    for (const line of source.split('\n')) {
      const match = line.match(/^\s*(?:export\s+)?[A-Z][A-Z0-9_]*\s*=\s*(.*?)\s*$/u);
      if (!match) continue;
      const value = match[1].replace(/^(['"])(.*)\1$/u, '$2');
      if (value.length < 16 || /^(?:your[-_]|replace|example|placeholder|<)/iu.test(value)) continue;
      checkedValues += 1;
      assert(!html.includes(value), 'A local configuration value appeared in the bundle');
    }
  }
}

const evidence = await mkdtemp(path.join(tmpdir(), 'explain-it-twice-proof-'));
const downloaded = path.join(evidence, 'downloaded-lesson.html');
await writeFile(downloaded, html);
const profile = path.join(evidence, 'chrome-profile');
const executable = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const browser = spawn(executable, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
  '--disable-component-update', '--disable-sync', '--disable-default-apps', 'about:blank',
], { stdio: 'ignore' });
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let socket;
let spawnError;
browser.on('error', error => { spawnError = error; });
const pending = new Map();
let commandId = 0;
const requests = [];
const errors = [];
const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++commandId;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10_000);
  pending.set(id, { resolve, reject, timer });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const result = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
};
const until = async expression => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await evaluate(expression)) return;
    await delay(50);
  }
  throw new Error(`Browser assertion timed out: ${expression}`);
};
try {
  let port;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (spawnError) throw spawnError;
    try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(100);
  }
  assert(port, 'Chrome did not expose DevTools');
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id); clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    } else if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
    else if (message.method === 'Runtime.exceptionThrown') errors.push('Runtime exception');
    else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text);
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  await command('Page.enable'); await command('Runtime.enable'); await command('Log.enable'); await command('Network.enable');
  await command('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const version = await command('Browser.getVersion');
  await command('Page.navigate', { url: pathToFileURL(downloaded).href });
  await until('document.querySelector("input[type=number]") !== null');
  assert.equal(await evaluate('navigator.onLine'), false, 'Browser must be offline');
  assert.equal(await evaluate('document.querySelectorAll("script[src],link[rel=stylesheet]").length'), 0);
  assert.equal(await evaluate('document.body.textContent.includes("Confirmation: A and B.")'), false, 'Outcome revealed before prediction');
  const press = async (key, code, virtualKey) => {
    await command('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: virtualKey, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
    await command('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKey });
  };
  const tabUntil = async expression => {
    for (let index = 0; index < 40; index += 1) {
      if (await evaluate(expression)) return;
      await press('Tab', 'Tab', 9);
    }
    throw new Error(`Keyboard focus did not reach: ${expression}`);
  };
  await command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const initial = await evaluate('document.querySelector("article h1").textContent');
  await tabUntil('document.activeElement?.textContent.trim() === "Shuffle question"');
  await press('Enter', 'Enter', 13);
  await until(`document.querySelector("article h1").textContent !== ${JSON.stringify(initial)}`);
  await tabUntil('document.activeElement?.textContent.trim() === "Last-seat walkthrough"');
  await press('Enter', 'Enter', 13);
  await until('document.querySelector("article h1").textContent === "One seat. Two requests."');
  await tabUntil('document.activeElement?.matches("input[type=number]")');
  await press('Tab', 'Tab', 9);
  assert(await evaluate('document.activeElement?.matches("select")'));
  await command('Input.dispatchKeyEvent', { type: 'keyDown', key: 'o', code: 'KeyO', text: 'o', windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 31 });
  await command('Input.dispatchKeyEvent', { type: 'keyUp', key: 'o', code: 'KeyO', windowsVirtualKeyCode: 79, nativeVirtualKeyCode: 31 });
  assert.equal(await evaluate('document.activeElement.value'), 'A');
  await press('Tab', 'Tab', 9);
  assert(await evaluate('document.activeElement?.matches("textarea")'));
  await command('Input.insertText', { text: 'The transaction allows only one confirmation.' });
  await tabUntil('document.activeElement?.textContent === "Commit first response"');
  await press('Enter', 'Enter', 13);
  await until('document.activeElement?.getAttribute("role") === "alert"');
  assert.equal(await evaluate('document.querySelector("textarea").value'), 'The transaction allows only one confirmation.');
  assert.equal(await evaluate('document.body.textContent.includes("Confirmation: A and B.")'), false);
  await tabUntil('document.activeElement?.matches("input[type=number]")');
  await command('Input.insertText', { text: '0' });
  await tabUntil('document.activeElement?.textContent === "Commit first response"');
  await press('Enter', 'Enter', 13);
  await until('document.activeElement?.tagName === "SECTION" && document.querySelector("[role=status]") !== null');
  await tabUntil('document.activeElement?.textContent === "Next"');
  for (let step = 0; step < 4; step += 1) await press('Enter', 'Enter', 13);
  await until('document.querySelector("[role=status]").textContent.includes("Capacity violated")');
  assert(await evaluate('document.body.textContent.includes("0 seats left. Confirmation: A and B.")'));
  const tap = async text => {
    const point = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(item => item.textContent.trim() === ${JSON.stringify(text)});
      if (!button || button.disabled) throw new Error('Missing or disabled touch control');
      button.scrollIntoView({ block: 'center' });
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  for (const width of [360, 1280]) {
    await command('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 360 });
    await command('Emulation.setTouchEmulationEnabled', { enabled: width === 360, maxTouchPoints: 1 });
    if (width === 360) {
      await tap('Restart replay');
      await until('document.querySelector("[role=status]").textContent.includes("Step 0 of 4")');
      for (let step = 0; step < 4; step += 1) await tap('Next');
      await until('document.querySelector("[role=status]").textContent.includes("Capacity violated")');
    }
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), `Horizontal overflow at ${width}px`);
    const screenshot = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    await writeFile(path.join(evidence, `replay-${width}.png`), Buffer.from(screenshot.data, 'base64'));
  }
  const remote = requests.filter(url => !url.startsWith('file:') && !url.startsWith('data:'));
  assert.deepEqual(remote, [], 'Unexpected network-panel service request');
  assert.deepEqual(errors, [], 'Browser or CSP errors');
  const proof = {
    browser: version.product, freshProfile: true, signedIn: false, offline: true, fileUrl: true,
    replay: 'A reads → B reads → A writes → B writes: zero seats, two confirmations, capacity violated',
    networkPanelRequests: requests, remoteServiceCalls: remote.length, browserErrors: errors,
    viewportWidths: [360, 1280], horizontalOverflow: false, keyboardPredictionAndReplay: true, emptyInputRecovery: true, mobileTouchReplay: true, localConfigurationValuesChecked: checkedValues,
    artifactSha256: createHash('sha256').update(html).digest('hex'),
  };
  await writeFile(path.join(evidence, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
  process.stdout.write(`Offline Chrome replay passed. Remote service calls: 0. Local configuration values checked: ${checkedValues}.\nEvidence: ${evidence}\n`);
} finally {
  socket?.close();
  browser.kill('SIGTERM');
  await new Promise(resolve => { if (browser.exitCode !== null || spawnError) resolve(); else { browser.once('exit', resolve); setTimeout(resolve, 5000).unref(); } });
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
