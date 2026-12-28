// The page without a browser: runs the scripts of site/index.html against a minimal stand-in for the DOM.
// It knows only what app.js uses. Usage: const page = await open({ search: '?users=8' }); page.$('users').value
const fs = require('fs'), path = require('path'), vm = require('vm');
const SITE = path.join(__dirname, '..', 'site'), html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
const attrs = text => Object.fromEntries([...text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k, v ?? '']));
const plain = text => text.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

class Element {
  constructor(tag = 'div', a = {}, inner = '') {
    Object.assign(this, { tagName: tag.toUpperCase(), id: a.id || '', type: a.type || (tag === 'input' ? 'text' : ''), hidden: 'hidden' in a, disabled: false, dataset: {}, children: [], listeners: {}, clientWidth: 800, offsetWidth: 100, textContent: '', placeholder: '', style: { setProperty() { } } });
    this.checked = this.defaultChecked = 'checked' in a;
    this.text = this.defaultValue = a.value ?? '';
    this.innerHTML = inner;
    if (/^t(able|head|body)$/.test(tag)) Object.assign(this, { tHead: new Element('row'), tBodies: [new Element('row')] });
    if (tag === 'row') this.rows = [new Element()];
  }
  get innerHTML() { return this.markup; }
  set innerHTML(text) {
    this.markup = text;
    if (this.tagName !== 'SELECT') return;
    this.options = [...text.matchAll(/<option\b([^>]*)>([^<]*)/g)].map(([, a, label]) => { const o = attrs(a); return { value: plain(o.value ?? label), disabled: 'disabled' in o, defaultSelected: 'selected' in o }; });
    this.text = (this.options.find(o => o.defaultSelected) || this.options[0])?.value ?? '';
  }
  get value() { return this.text; }
  set value(v) { this.text = this.tagName !== 'SELECT' || this.options.some(o => o.value === String(v)) ? String(v) : ''; }
  addEventListener(type, f) { (this.listeners[type] ??= []).push(f); }
  dispatchEvent(e) { e.target ??= this; for (const f of this.listeners[e.type] || []) f(e); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  setAttribute() { } removeAttribute() { } append() { } focus() { } blur() { } select() { } scrollIntoView() { }
}

// Models and machines come from fixtures/page.json, so that the weekly refresh of the data cannot fail a test of the code; real = the data of the site
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'page.json'), 'utf8'), fixture = name => JSON.parse(FIXTURE)[name];
// version = the ?v= that the deployment adds to the scripts, stored = localStorage of an earlier visit
// live = the version in the page that the server has now; reloaded = the version this page already reloaded itself for
async function open({ search = '', stored = {}, version = '', files = {}, live = version, reloaded = null, real = false } = {}) {
  if (!real) files = { ...JSON.parse(FIXTURE), ...files };
  const els = {}, fetched = [], reloads = [], session = new Map(reloaded ? [['reloaded', reloaded]] : []), storage = new Map(Object.entries(stored).map(([k, v]) => ['aihw:' + k, JSON.stringify(v)])), global = {};
  for (const [, tag, a, inner] of html.matchAll(/<(select|table)\b([^>]*\bid="[^>]*)>([\s\S]*?)<\/\1>/g)) els[attrs(a).id] = new Element(tag, attrs(a), inner);
  for (const [, tag, a] of html.matchAll(/<(\w+)\b([^>]*\bid="[^>]*)>/g)) els[attrs(a).id] ??= new Element(tag, attrs(a));
  const document = {
    getElementById: id => els[id] || null, body: new Element('body'), currentScript: null, execCommand: () => false,
    createElement: tag => new Element(tag), querySelectorAll: s => { if (s !== 'input[id], select[id]') throw new Error('unknown selector ' + s); return Object.values(els).filter(e => /^(INPUT|SELECT)$/.test(e.tagName)); }
  };
  const context = vm.createContext({
    document, console, URL, URLSearchParams, Blob, Response, CompressionStream, DecompressionStream, TextEncoder, atob, btoa, structuredClone, navigator: {}, Event: class { constructor(type) { this.type = type; } },
    setTimeout: (f, ms) => setTimeout(f, ms).unref(), clearTimeout, ResizeObserver: class { observe() { } }, history: { replaceState() { } },
    location: { search, hash: '', pathname: '/', origin: 'http://localhost', hostname: 'localhost', reload: () => reloads.push(session.get('reloaded')) },
    sessionStorage: { getItem: k => session.get(k) ?? null, setItem: (k, v) => session.set(k, v) },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
    addEventListener: (type, f) => (global[type] ??= []).push(f),
    fetch: async url => {
      fetched.push(url);
      if (/^https?:/.test(url)) throw new Error('no network in tests');
      if (url.startsWith('/')) return { ok: true, text: async () => `<script src="app.js?v=${live}"></script>` };
      const name = url.split('?')[0], text = files[name] ? JSON.stringify(files[name]) : fs.readFileSync(path.join(SITE, name), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    }
  });
  context.window = context;
  for (const [, src] of html.matchAll(/<script src="([^"]+)"/g)) {
    document.currentScript = { src: 'http://localhost/' + src + (version && '?v=' + version) };
    vm.runInContext(fs.readFileSync(path.join(SITE, src), 'utf8'), context, { filename: src });
  }
  document.currentScript = null;
  for (let i = 0; !els.bench.tBodies[0].innerHTML && i < 200; i++) await new Promise(r => setTimeout(r, 10));
  await new Promise(r => setTimeout(r, 20));
  if (!els.hwt.tBodies[0].innerHTML) throw new Error('the page did not load: ' + els.mSub.textContent);
  return {
    $: id => els[id], fetched, reloads,
    set(id, v) { const e = els[id]; if (typeof v === 'boolean') e.checked = v; else e.value = v; const ev = { type: 'input', target: e }; for (const f of global.input || []) f(ev); e.dispatchEvent(ev); },
    click(id, target = els[id]) { els[id].dispatchEvent({ type: 'click', target }); }
  };
}
module.exports = { open, plain, fixture };
