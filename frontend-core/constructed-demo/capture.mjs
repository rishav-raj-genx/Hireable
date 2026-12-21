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
  const media = path.join(root, 'docs/constructed/media');
  await (await import('node:fs/promises')).mkdir(media, { recursive: true });
  const captures = [];
  const click = async text => {
    await evaluate(`(() => {
      const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === ${JSON.stringify(text)});
      if (!button || button.disabled) throw new Error('Missing or disabled button: ' + ${JSON.stringify(text)});
      button.click();
    })()`);
  };
  const fill = async (selector, text) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await command('Input.insertText', { text });
  };
  const select = async (selector, value) => {
    await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      node.value = ${JSON.stringify(value)};
      node.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  const capture = async (name, selector, maxHeight = 2000) => {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const replay = name.startsWith('02-') || name.startsWith('03-');
    const narrow = name.startsWith('03-');
    const clip = await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) throw new Error('Missing capture region');
      const r = node.getBoundingClientRect();
      const end = ${replay} ? node.querySelector(':scope > section:has(> h3)').getBoundingClientRect().bottom - r.top + 24 : r.height + 24;
      return { x: ${narrow} ? 0 : Math.max(0, r.x + scrollX - 12), y: Math.max(0, r.y + scrollY - 12),
        width: ${narrow} ? innerWidth : Math.min(innerWidth, r.width + 24), height: Math.min(${maxHeight}, end), scale: 1 };
    })()`);
    const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
    await writeFile(path.join(media, name), Buffer.from(result.data, 'base64'));
    captures.push({ name, width: clip.width, height: clip.height });
  };
  await command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await click('Last-seat walkthrough');
  await until('document.querySelector("article h1").textContent === "One seat. Two requests."');
  await fill('input[type=number]', '0');
  await select('select[name="recipients"]', 'A');
  await fill('textarea', 'FICTIONAL WALKTHROUGH ANSWER — not learner data: I expect only A to confirm because there is one seat.');
  await capture('01-predict-before-feedback.png', 'form');
  await click('Commit first response');
  await until('document.querySelector("[role=status]") !== null');
  for (let step = 0; step < 4; step += 1) await click('Next');
  await until('document.querySelector("[role=status]").textContent.includes("Capacity violated")');
  assert(await evaluate('document.body.textContent.includes("0 seats left. Confirmation: A and B.")'));
  assert(await evaluate('document.body.textContent.includes("Confirmations (2)")'));
  const replaySelector = 'section:has(> h2):has(> [role=status])';
  await capture('02-zero-seats-two-confirmations.png', replaySelector, 1000);
  await command('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 1, mobile: true });
  assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
  await capture('03-narrow-replay-360px.png', replaySelector, 1700);
  await command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate('document.querySelectorAll("input[type=radio]")[2].click()');
  await click('Test chosen fix');
  await until('document.body.textContent.includes("Capacity preserved for this order")');
  await click('Try all six orders');
  await until('document.body.textContent.includes("Chosen fix preserves capacity in 6 of 6")');
  const visibleRows = await evaluate('[...document.querySelectorAll("tbody tr")].map(row => [...row.querySelectorAll("td")].slice(0, 2).map(cell => cell.textContent.trim()))');
  assert.deepEqual(visibleRows, [
    ['0 / 1', '0 / 1Passed'], ['0 / 2', '0 / 1Passed'], ['0 / 2', '0 / 1Passed'],
    ['0 / 2', '0 / 1Passed'], ['0 / 2', '0 / 1Passed'], ['0 / 1', '0 / 1Passed'],
  ]);
  await capture('04-repair-all-six-orders.png', 'section:has(> table)');
  await click('Try the library problem independently');
  await until('document.querySelectorAll("textarea").length === 4');
  await fill('textarea[id$="-risk"]', 'FICTIONAL WALKTHROUGH ANSWER — not learner data: Both read one before either writes. Two loans are promised for one copy.');
  await fill('textarea[id$="-protection"]', 'FICTIONAL: Atomically reduce current availability only if positive.');
  await fill('textarea[id$="-messages"]', 'FICTIONAL: Confirm Noor only after a returned row and successful commit. Ishan gets no copy when zero rows return.');
  await click('Commit library explanation');
  await until('document.body.textContent.includes("Compare your original explanations")');
  await capture('05-library-transfer-self-review.png', 'section:has(> h2):has(> div > section[aria-label="Seat explanation review"])');
  const remote = requests.filter(url => !url.startsWith('file:') && !url.startsWith('data:'));
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
  await writeFile(path.join(media, 'capture-proof.json'), JSON.stringify({
    artifactSha256: createHash('sha256').update(html).digest('hex'),
    browser: version.product, offline: true, fictionalWalkthrough: true, learnerOutcomesMeasured: false,
    remoteServiceCalls: remote.length, browserErrors: errors, narrowViewport: 360, narrowOverflow: false,
    visibleRows, captures,
  }, null, 2) + '\n');
  process.stdout.write(`Captured ${captures.length} actual UI images in docs/constructed/media.\n`);
} finally {
  socket?.close();
  browser.kill('SIGTERM');
  await new Promise(resolve => { if (browser.exitCode !== null || spawnError) resolve(); else { browser.once('exit', resolve); setTimeout(resolve, 5000).unref(); } });
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
