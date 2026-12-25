// Takes the screenshots of the documentation (docs/screenshot-*.jpg) from the working copy of site/ in a clean headless Chrome.
// Usage: node scripts/screenshots.js   (Node.js 22 or newer; CHROME = path to the browser when it is not in the usual place)
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..'), SITE = path.join(ROOT, 'site'), WIDTH = 1400, PAD = 14; // the bottom edge has no padding, the next row would show
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(p => fs.existsSync(p));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
const MODEL = 'Qwen/Qwen4-35B-A3B', cmp = [['native', 'api-Hetzner Inference API-Qwen4 35B'], ['q4', 'apple-macmini-applem5pro-15-16-64'], ['q4', 'own-dgxspark'], ['fp8', 'hetzner-gex63']].map(x => [MODEL, ...x].join('~')).join('|');
const QUERY = new URLSearchParams({ model: MODEL, users: '4', cmp });
// name: [first element, last element]; the picture spans from the top of the first to the bottom of the last one
const SHOTS = {
  calculation: ['#vysledek h2', '#recs'],
  costs: ['#costBox h3', '#costTxt'],
  hardware: ['#tabs', '#hwt tbody tr:nth-child(9)'],
  models: ['#vyber h2', '#mt tbody tr:nth-child(7)'],
  comparison: ['#porovnani h2', '#cmpt'],
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  if (!CHROME) throw new Error('Chrome not found, set CHROME');
  const server = http.createServer((req, res) => {
    const file = path.join(SITE, path.basename(new URL(req.url, 'http://x').pathname) || 'index.html');
    fs.readFile(file, (e, data) => { res.writeHead(e ? 404 : 200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' }); res.end(e ? '' : data); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--lang=cs', 'about:blank'], { stdio: 'ignore' });
  const closed = new Promise(r => chrome.on('exit', r));
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(portFile) || !fs.readFileSync(portFile, 'utf8').includes('\n'); i++) { if (i > 100) throw new Error('Chrome did not start'); await sleep(100); }
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map(), errors = [];
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text); waiting.get(m.id)?.(m); waiting.delete(m.id); };
    let id = 0;
    const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++id, m => m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result)); ws.send(JSON.stringify({ id, method, params })); });
    const run = async expression => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 1000, deviceScaleFactor: 1.5, mobile: false });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?${QUERY}` });
    for (let i = 0; !await run(`document.querySelectorAll('#hwt tbody tr').length > 9 && document.fonts.status === 'loaded'`); i++) { if (i > 100) throw new Error('the page did not load'); await sleep(100); }
    await run(`document.head.insertAdjacentHTML('beforeend', '<style>#cmpBar{display:none!important}</style>')`); // floats over the page
    await sleep(500);
    for (const [name, [first, last]] of Object.entries(SHOTS)) {
      const [top, bottom] = await run(`[${JSON.stringify(first)}, ${JSON.stringify(last)}].map((s, i) => { const r = document.querySelector(s).getBoundingClientRect(); return (i ? r.bottom : r.top) + scrollY; })`);
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: true, clip: { x: 0, y: top - PAD, width: WIDTH, height: bottom - top + PAD + 2, scale: 1 } });
      const file = path.join('docs', `screenshot-${name}.jpg`);
      fs.writeFileSync(path.join(ROOT, file), Buffer.from(data, 'base64'));
      console.log(`${file}: ${WIDTH} × ${Math.round(bottom - top + PAD + 2)}`);
    }
    if (errors.length) throw new Error('errors on the page: ' + errors.join('; '));
    ws.close();
  } finally {
    chrome.kill(); await closed; server.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
main().catch(e => { console.error(e.message); process.exit(1); });
