// Shareable settings in the URL.
//   readable    ?model=Qwen/Qwen4-35B-A3B&users=8&hw=own-rtx5090   only values that differ from the defaults
//   compressed  ?s=<deflate + base64url of the same data as JSON>  for pasted models and links over MAX_URL characters
// Everything read from a URL is untrusted: only known keys and short plain values pass, a model config goes through trimConfig.
const MAX_URL = 1800; // chat apps and older proxies cut links at about 2,000 characters
const MODEL_ID = /^\w[\w.-]*\/\w[\w.-]*$/;
const MAX_CMP = 4; // combinations in the comparison
const MAX_PACKED = 20000, MAX_JSON = 200000; // limits when reading, against oversized or bomb-like input

const b64url = {
  encode: bytes => btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  decode: s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
};
async function pack(obj) {
  const stream = new Blob([JSON.stringify(obj)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return b64url.encode(new Uint8Array(await new Response(stream).arrayBuffer()));
}
async function unpack(text) {
  if (!/^[\w-]+$/.test(text) || text.length > MAX_PACKED) throw new Error('invalid link');
  const reader = new Blob([b64url.decode(text)]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_JSON) { reader.cancel(); throw new Error('link data too large'); }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}

// state: { model, entry (pasted model only), hw, groups: [], inputs: { id: string | boolean } }; defaults: inputs of a fresh page
async function shareUrl(base, state, defaults) {
  const flat = {};
  if (state.model) flat.model = state.model;
  const byHand = !(+state.inputs?.reqs > 0); // a volume entered by hand counts only without requests per day; readers take tin / tout as a sign of it
  for (const [k, v] of Object.entries(state.inputs || {})) if (k in defaults && v !== defaults[k] && (byHand || (k !== 'tin' && k !== 'tout'))) flat[k] = typeof v === 'boolean' ? (v ? '1' : '0') : String(v);
  if (state.groups?.length) flat.groups = state.groups.join(',');
  if (state.hw) flat.hw = state.hw;
  if (state.cmp?.length) flat.cmp = state.cmp.map(c => [c.model, c.quant, c.hw].join('~')).join('|');
  if (!state.entry) {
    const url = base + '?' + new URLSearchParams(flat).toString().replace(/%2F/g, '/').replace(/%2C/g, ',');
    if (url.length <= MAX_URL) return url;
  }
  return base + '?s=' + await pack(state.entry ? { ...flat, entry: state.entry } : flat);
}

// Returns the same shape as state (inputs hold only the keys present in the link), or null when the URL carries no settings
async function readShare(search, defaults) {
  const params = new URLSearchParams(search);
  let raw = Object.fromEntries(params);
  if (params.has('s')) raw = await unpack(params.get('s'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid link');
  const text = v => (typeof v === 'string' && v.length <= 200 ? v : null);
  const out = { model: null, entry: null, hw: null, groups: null, cmp: null, inputs: {} };
  // the id ends up in copyable shell commands, so nothing but a plain org/name may pass, for pasted models too
  if (MODEL_ID.test(text(raw.model) || '')) out.model = raw.model;
  out.hw = text(raw.hw) || null; // only compared with known rows
  if (text(raw.groups)) out.groups = raw.groups.split(',');
  if (typeof raw.cmp === 'string' && raw.cmp.length <= 2000) {
    const items = raw.cmp.split('|').slice(0, MAX_CMP).map(x => x.split('~')).filter(([model, quant, hw]) => MODEL_ID.test(text(model) || '') && /^\w{1,20}$/.test(quant || '') && text(hw));
    if (items.length) out.cmp = items.map(([model, quant, hw]) => ({ model, quant, hw }));
  }
  for (const [k, d] of Object.entries(defaults)) {
    const v = Object.hasOwn(raw, k) ? text(raw[k]) : null;
    if (v != null) out.inputs[k] = typeof d === 'boolean' ? v === '1' || v === 'true' : v;
  }
  const e = raw.entry, num = x => (typeof x === 'number' && isFinite(x) && x > 0 ? x : undefined);
  if (e && typeof e === 'object' && e.c && typeof e.c === 'object') {
    const E = typeof trimConfig === 'function' ? { trimConfig, normalize, isUsableModel } : require('./engine.js');
    out.entry = {
      id: out.model || 'vlastní model', c: E.trimConfig(e.c), custom: true, meta: {},
      st: num(e.st?.total) ? { total: e.st.total, totalFileSize: num(e.st.totalFileSize) || 0 } : null,
      ov: { ...(num(e.ov?.total) ? { total: e.ov.total } : {}), ...(num(e.ov?.active) ? { active: e.ov.active, src: 'zadáno' } : {}) }
    };
    if (!E.isUsableModel(E.normalize(out.entry.c, out.entry.st, out.entry.id, out.entry.ov))) throw new Error('unusable model');
  }
  return out.model || out.entry || out.hw || out.groups || out.cmp || Object.keys(out.inputs).length ? out : null;
}

if (typeof module !== 'undefined') module.exports = { shareUrl, readShare, pack, unpack, MAX_URL };
