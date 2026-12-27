// Tiny Chrome DevTools helper for tests.  node cdp.mjs eval "js" | shot FILE.png | errors
import { writeFileSync } from 'node:fs';
const PORT = process.env.CDP_PORT || 9333; const [cmd, arg] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('127.0.0.1:8765'));
if (!page) { console.log('no test page open'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r));
let id = 0; const waiting = new Map(), events = [];
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } else if (m.method) events.push(m); });
const call = (method, params = {}) => new Promise(r => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
if (cmd === 'eval') {
  const r = await call('Runtime.evaluate', { expression: arg, returnByValue: true, awaitPromise: true, timeout: 900000 });
  if (r.result?.exceptionDetails) console.log('EXCEPTION:', r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  else console.log(typeof r.result?.result?.value === 'string' ? r.result.result.value : JSON.stringify(r.result?.result?.value));
} else if (cmd === 'shot') {
  const m = await call('Page.getLayoutMetrics'); const full = process.argv[4] === 'full';
  const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, clip: full ? { x: 0, y: 0, width: m.result.cssContentSize.width, height: Math.min(m.result.cssContentSize.height, 6000), scale: 1 } : undefined });
  writeFileSync(arg, Buffer.from(r.result.data, 'base64')); console.log('saved', arg);
} else if (cmd === 'size') { const [w, h] = arg.split('x').map(Number); await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 }); console.log('size', w, h); }
if (cmd === 'mshot') {   // phone-width screenshot of the whole page: node cdp.mjs mshot FILE.png 390x844
  const [w, h] = (process.argv[4] || '390x844').split('x').map(Number);
  await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: true });
  await new Promise(r => setTimeout(r, 900));
  const m = await call('Page.getLayoutMetrics');
  const info = await call('Runtime.evaluate', { expression: "JSON.stringify({scrollW: document.documentElement.scrollWidth, innerW: innerWidth, overflowing: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed').slice(0, 6).map(e => e.tagName + '#' + e.id + '.' + e.className)})", returnByValue: true });
  console.log(info.result.result.value);
  const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: w, height: Math.min(m.result.cssContentSize.height, 9000), scale: 1 } });
  writeFileSync(arg, Buffer.from(r.result.data, 'base64')); console.log('saved', arg, m.result.cssContentSize.height);
  await call('Emulation.clearDeviceMetricsOverride');
}
ws.close();
