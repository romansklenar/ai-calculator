// Výpočetní jádro kalkulačky: normalizace HF config.json + odhad paměti a rychlosti.
const KEEP = ['model_type','architectures','num_hidden_layers','n_layer','num_layers','hidden_size','d_model','num_attention_heads','num_key_value_heads','head_dim','qk_head_dim','global_head_dim','num_global_key_value_heads','kv_lora_rank','qk_rope_head_dim','qk_nope_head_dim','v_head_dim','sliding_window','use_sliding_window','layer_types','linear_attn_config','hybrid_override_pattern','num_kv_shared_layers','num_experts','n_routed_experts','num_local_experts','num_experts_per_tok','num_experts_per_token','top_k_experts','moe_topk','n_shared_experts','num_shared_experts','shared_expert_intermediate_size','moe_intermediate_size','intermediate_size','routed_expert_hidden_size','moe_latent_size','moe_shared_expert_intermediate_size','mlp_hidden_act','moe_layer_freq','mlp_layer_types','first_k_dense_replace','num_nextn_predict_layers','mtp_num_hidden_layers','max_position_embeddings','vocab_size','torch_dtype','dtype','quantization_config','compress_ratios','index_topk','index_head_dim','linear_num_value_heads','linear_num_key_heads','linear_key_head_dim','linear_value_head_dim','linear_conv_kernel_dim','mamba_num_heads','mamba_head_dim','ssm_state_size','enable_moe_block','full_attention_interval','sliding_window_pattern','attention_chunk_size','no_rope_layers','transformers_version','vision_config','audio_config'];

const num = x => (typeof x === 'number' && isFinite(x) ? x : null);
const STR = new Set(['mlp_hidden_act', 'model_type', 'torch_dtype', 'dtype', 'transformers_version', 'hybrid_override_pattern']);
const BOOL = new Set(['use_sliding_window', 'enable_moe_block']);
const ARR = new Set(['architectures', 'layer_types', 'mlp_layer_types', 'moe_layer_freq', 'compress_ratios', 'no_rope_layers']);
const str = v => typeof v === 'string' ? v.slice(0, 200) : null;

// Vybere a typově vyčistí pole configu: config může pocházet od kohokoli (vložený config.json, HF repozitář).
function trimConfig(cfg) {
  const T = cfg.text_config || cfg.llm_config || cfg.language_config || cfg.thinker_config?.text_config || cfg;
  const out = {};
  for (const k of KEEP) {
    let v = T[k] ?? cfg[k];
    if (v == null) continue;
    if (k === 'vision_config' || k === 'audio_config') v = true;
    else if (k === 'quantization_config') v = typeof v === 'object' ? { quant_method: str(v.quant_method), fmt: str(v.fmt), bits: num(v.bits) } : null;
    else if (k === 'linear_attn_config') v = typeof v === 'object' ? { full_attn_layers: Array.isArray(v.full_attn_layers) ? v.full_attn_layers.filter(x => num(x) != null) : null, num_heads: num(v.num_heads), head_dim: num(v.head_dim) } : null;
    else if (STR.has(k)) v = str(v);
    else if (BOOL.has(k)) v = typeof v === 'boolean' ? v : null;
    else if (ARR.has(k)) v = Array.isArray(v) ? v.filter(x => num(x) != null || typeof x === 'string' || typeof x === 'boolean').map(x => typeof x === 'string' ? x.slice(0, 60) : x) : null;
    else v = num(v);
    if (v != null) out[k] = v;
  }
  return out;
}

function normalize(c, st, id, ov) {
  // jen konečná čísla: config může pocházet od kohokoli (vložený config.json, HF repozitář)
  const g = (...ks) => { for (const k of ks) if (num(c[k]) != null) return c[k]; return null; };
  const L = g('num_hidden_layers', 'n_layer', 'num_layers') || 0;
  const h = g('hidden_size', 'd_model') || 0;
  const nH = g('num_attention_heads') || 1;
  const nKV = g('num_key_value_heads') ?? nH;
  let hd = num(c.head_dim) > 0 ? c.head_dim : (num(c.qk_head_dim) > 0 ? c.qk_head_dim : h / nH);
  let E = g('num_experts', 'n_routed_experts', 'num_local_experts') || 0;
  if (c.enable_moe_block === false) E = 0;
  const k = E ? (g('num_experts_per_tok', 'num_experts_per_token', 'top_k_experts', 'moe_topk') || 0) : 0;
  const shared = E ? (g('n_shared_experts', 'num_shared_experts') ?? (c.shared_expert_intermediate_size ? 1 : 0)) : 0;
  const mi = E ? (g('moe_intermediate_size') || g('intermediate_size') || 0) : 0;
  const eh = g('routed_expert_hidden_size', 'moe_latent_size') || h; // latentní MoE: experti v menší dimenzi
  const mats = /relu2/.test(c.mlp_hidden_act || '') ? 2 : 3; // ReLU² MLP má 2 matice, SwiGLU 3
  const mtp = g('num_nextn_predict_layers', 'mtp_num_hidden_layers') || 0;
  let moeL = 0;
  if (E) {
    if (Array.isArray(c.moe_layer_freq)) moeL = c.moe_layer_freq.filter(Boolean).length;
    else if (Array.isArray(c.mlp_layer_types)) moeL = c.mlp_layer_types.filter(x => x === 'sparse').length;
    else if (typeof c.hybrid_override_pattern === 'string') moeL = [...c.hybrid_override_pattern].filter(x => x === 'E').length;
    else moeL = L - (c.first_k_dense_replace || 0);
    moeL += mtp;
  }

  // Typy vrstev
  let full = L, slide = 0, lin = 0, linKind = '', win = num(c.sliding_window) || 0, notes = [];
  const lac = c.linear_attn_config;
  if (lac && Array.isArray(lac.full_attn_layers)) {
    full = Math.min(L, lac.full_attn_layers.length); lin = L - full; linKind = 'kda';
  } else if (Array.isArray(c.layer_types)) {
    const lt = c.layer_types;
    full = lt.filter(x => /full|global|deepseek_sparse|^attention$/.test(x)).length;
    slide = lt.filter(x => /slid|local|chunk/.test(x)).length;
    lin = lt.length - full - slide;
    linKind = lt.some(x => x === 'conv') ? 'conv' : (lac ? 'kda' : 'gdn');
  } else if (typeof c.hybrid_override_pattern === 'string') {
    const p = [...c.hybrid_override_pattern];
    full = p.filter(x => x === '*').length; lin = p.filter(x => x === 'M').length; linKind = 'mamba';
  } else if (num(c.full_attention_interval) > 1 && c.linear_num_value_heads) {
    full = Math.round(L / c.full_attention_interval); lin = L - full; linKind = 'gdn';
  } else if (num(c.sliding_window_pattern) > 1 && win) {
    full = Math.floor(L / c.sliding_window_pattern); slide = L - full;
  } else if (Array.isArray(c.no_rope_layers) && num(c.attention_chunk_size)) {
    slide = c.no_rope_layers.filter(Boolean).length; full = L - slide; win = c.attention_chunk_size;
  } else if (win && c.use_sliding_window !== false && !Array.isArray(c.compress_ratios)) {
    full = 0; slide = L;
  }
  if (num(c.num_kv_shared_layers) > 0 && L) {
    const f = (L - c.num_kv_shared_layers) / L; full = Math.round(full * f); slide = Math.round(slide * f);
  }

  // KV cache: prvků na token na vrstvu
  const mla = num(c.kv_lora_rank) > 0;
  let kvFull, kvSlide;
  if (mla) {
    kvFull = c.kv_lora_rank + (c.qk_rope_head_dim || 0) + (c.index_topk ? (c.index_head_dim || 128) / 2 : 0);
    kvSlide = kvFull;
  } else {
    kvFull = 2 * (c.num_global_key_value_heads || nKV) * (c.global_head_dim || hd);
    kvSlide = 2 * nKV * hd;
  }
  let compress = null;
  if (Array.isArray(c.compress_ratios)) {
    // DeepSeek V4: sdílený latentní KV (head_dim) komprimovaný poměrem r + okno sliding_window
    const r = c.compress_ratios.slice(0, L);
    const big = r.every(x => x === 0 || x >= 4);
    const inv = big ? r.reduce((s, x) => s + (x ? 1 / x : 0), 0) / r.length : (1 / 4 + 1 / 128) / 2;
    kvFull = hd; compress = { inv, win: win || 128 };
    full = L; slide = 0;
    notes.push(big ? 'KV cache komprimovaná (DeepSeek V4, poměry z configu)' : 'KV cache komprimovaná (DeepSeek V4.x) – poměr odhadnut');
  }

  // Stav lineární attention na sekvenci (bajty, fp32)
  let linState = 0;
  if (lin) {
    let per;
    if (linKind === 'gdn' && c.linear_num_value_heads) {
      const vH = c.linear_num_value_heads, kH = c.linear_num_key_heads || 16, kd = c.linear_key_head_dim || 128, vd = c.linear_value_head_dim || 128;
      per = vH * kd * vd * 4 + (2 * kH * kd + vH * vd) * ((c.linear_conv_kernel_dim || 4) - 1) * 2;
    } else if (linKind === 'kda' && lac) {
      per = (lac.num_heads || nH) * (lac.head_dim || 128) ** 2 * 4;
    } else if (linKind === 'mamba') {
      per = (c.mamba_num_heads || nH) * (c.mamba_head_dim || 64) * (c.ssm_state_size || 128) * 4;
    } else if (linKind === 'conv') {
      per = h * 3 * 2;
    } else per = nH * hd * hd * 4;
    linState = per * lin;
  }

  // Parametry
  let total = ov?.total ? ov.total * 1e9 : (st?.total || 0);
  const fileSize = st?.totalFileSize || 0;
  let active = null, activeSrc = 'config';
  const name = (id || '').split('/').pop();
  const ma = name.match(/[-_]A(\d+(?:\.\d+)?)B(?![a-z])/i) || name.match(/(\d+(?:\.\d+)?)B-\d+E\b/i);
  if (ma) { active = parseFloat(ma[1]) * 1e9; activeSrc = 'název'; }
  if (ov?.active) { active = ov.active * 1e9; activeSrc = ov.src || 'model card'; }
  if (!total) { total = estimateTotal({ L, h, nH, nKV, hd, E, shared, mi, eh, mats, moeL: moeL - mtp, full, slide, lin, linKind, c }); notes.push('Počet parametrů odhadnut z configu'); }
  if (active == null) {
    // aktivní = vše − neaktivní routovaní experti − MTP vrstvy (při generování se nepoužívají) − vstupní embeddingy (čte se jen 1 řádek)
    const expert = mats * eh * mi, emb = (c.vocab_size || 0) * h;
    active = E && k && mi ? Math.max(total * 0.02, total - (moeL - mtp) * (E - k) * expert - mtp * (E + shared) * expert - emb) : total;
  }
  const maxCtx = g('max_position_embeddings') || 32768;
  const dtype = c.quantization_config?.quant_method ? c.quantization_config.quant_method.toUpperCase() : (c.torch_dtype || c.dtype || 'bfloat16');

  return {
    id, L, h, nH, nKV, hd, E, k, shared, mi, moeL, full, slide, lin, linKind, win, mla, kvFull, kvSlide, compress,
    linState, total, active, activeSrc, fileSize, maxCtx, dtype, notes,
    vision: !!c.vision_config, audio: !!c.audio_config, tv: c.transformers_version || null, type: c.model_type || '?'
  };
}

// Hrubý odhad počtu parametrů z configu (jen když chybí metadata safetensors). moeL je bez MTP vrstev.
function estimateTotal({ L, h, nH, nKV, hd, E, shared, mi, eh, mats, moeL, full, slide, lin, linKind, c }) {
  const V = c.vocab_size || 32000;
  const attn = c.kv_lora_rank ? h * (nH * ((c.qk_nope_head_dim || 128) + (c.qk_rope_head_dim || 64))) + h * (c.kv_lora_rank + (c.qk_rope_head_dim || 64)) + c.kv_lora_rank * nH * ((c.qk_nope_head_dim || 128) + (c.v_head_dim || 128)) + nH * (c.v_head_dim || 128) * h
    : h * nH * hd * 2 + h * nKV * hd * 2;
  const dense = mats * h * (c.intermediate_size || 4 * h);
  const moe = E ? mats * eh * mi * E + mats * h * (c.moe_shared_expert_intermediate_size || mi) * shared : 0;
  const p = typeof c.hybrid_override_pattern === 'string' ? [...c.hybrid_override_pattern] : null;
  // Nemotron-H: '*' attention, 'M' Mamba, 'E' MoE, '-' dense MLP – každý znak je samostatná vrstva
  const nDense = p ? p.filter(x => x === '-').length : Math.max(0, L - moeL - (linKind === 'mamba' ? lin : 0));
  const nAttn = full + slide + (linKind === 'gdn' || linKind === 'kda' ? lin : 0);
  const nMamba = linKind === 'mamba' ? lin : 0;
  return nAttn * attn + nMamba * 6 * h * h + nDense * dense + moeL * moe + 2 * V * h;
}

// Kvantizace: efektivní bity na váhu
// gguf = název kvantizace v llama.cpp, mlx = bity MLX varianty, repo = značka kvantizovaného repozitáře (data/repos.json),
// vllm = formát použitelný ve vLLM/SGLang, need = potřebná HW podpora
const QUANTS = [
  { id: 'native', name: 'Nativní (soubory na HF)', bits: null, vllm: true },
  { id: 'bf16', name: 'BF16 / FP16', bits: 16, vllm: true },
  { id: 'fp8', name: 'FP8 (W8A8)', bits: 8.3, vllm: true, need: 'fp8', repo: 'fp8' },
  { id: 'q8', name: 'Q8_0 / INT8 / MLX 8bit', bits: 8.5, gguf: 'Q8_0', mlx: 8 },
  { id: 'q6', name: 'Q6_K', bits: 6.56, gguf: 'Q6_K', mlx: 8 },
  { id: 'q5', name: 'Q5_K_M', bits: 5.69, gguf: 'Q5_K_M', mlx: 4 },
  { id: 'q4', name: 'Q4_K_M / MLX 4bit', bits: 4.85, gguf: 'Q4_K_M', mlx: 4 },
  { id: 'awq', name: 'AWQ / GPTQ INT4', bits: 4.25, vllm: true, repo: 'awq' },
  { id: 'nvfp4', name: 'NVFP4 / MXFP4', bits: 4.5, vllm: true, need: 'fp4', repo: 'nvfp4' },
  { id: 'q3', name: 'Q3_K_M', bits: 3.91, gguf: 'Q3_K_M', mlx: 4 },
  { id: 'q2', name: 'Q2_K / IQ2 (nouzově)', bits: 2.8, gguf: 'Q2_K', mlx: 4 }
];

// Skutečné velikosti souborů kvantizací z HF (data/repos.json) podle id kvantizace
function quantSizes(r = {}) {
  const s = {}, g = r.gguf?.sizes || {};
  for (const q of QUANTS) {
    if (q.gguf && g[q.gguf]) s[q.id] = { b: g[q.gguf] };
    else if (q.repo && r[q.repo]?.size) s[q.id] = { b: r[q.repo].size };
  }
  if (!s.q4 && r.mlx4?.size) s.q4 = { b: r.mlx4.size };
  if (!s.q8 && r.mlx8?.size) s.q8 = { b: r.mlx8.size };
  return s;
}
// Položka katalogu -> normalizovaný model včetně skutečných velikostí kvantizací
function modelFromEntry(e) {
  const m = normalize(e.c, e.st, e.id, e.ov);
  m.qs = quantSizes(e.r);
  return m;
}
const isUsableModel = m => m.L > 0 && m.h > 0;

function weightBytes(m, q) {
  if (m.qs?.[q.id]) return m.qs[q.id].b; // skutečná velikost souborů z HF
  if (q.id === 'native') return m.fileSize || m.total * 2;
  return m.total * q.bits / 8;
}

// Paměťová potřeba pro daný scénář
function memory(m, q, s) {
  const W = weightBytes(m, q);
  const bpw = W / m.total; // bajty na parametr
  const kvB = s.kvBytes; // 2 fp16, 1 fp8, 0.56 q4
  const ctx = Math.min(s.ctx, m.maxCtx);
  let perSeq;
  if (m.compress) perSeq = m.full * m.kvFull * kvB * (ctx * m.compress.inv + Math.min(ctx, m.compress.win));
  else perSeq = (m.full * m.kvFull * ctx + m.slide * m.kvSlide * Math.min(ctx, m.win || ctx)) * kvB;
  const kvTotal = perSeq * s.users;
  const state = m.linState * s.users;
  const overhead = 1.0e9 + 0.06 * W;
  const kvPerTok = (m.full * m.kvFull + (m.win ? 0 : m.slide * m.kvSlide)) * kvB;
  return { W, bpw, kvTotal, perSeq, state, overhead, need: W + kvTotal + state + overhead, ctx, kvPerTok };
}

// Kalibrace (eff = využitelná část propustnosti paměti, lay = režie na vrstvu a krok v ms, pp = cluster pipeline parallel).
// Výchozí hodnoty; skutečné nastaví scripts/calibrate.js do data/calibration.json a build je vloží do hardware.json (setCal).
const CAL = {
  gpu: { eff: 0.7, lay: 0.08 }, unified: { eff: 0.7, lay: 0.05 }, apple: { eff: 0.65, lay: 0.1 }, tpu: { eff: 0.6, lay: 0.1 },
  tpEff: 0.85, tpLay: 0.04, ppEff: 0.8, cpuEff: 0.55, flEff: 0.45
};
function setCal(c) { for (const [k, v] of Object.entries(c || {})) if (k in CAL) CAL[k] = typeof v === 'object' ? { ...CAL[k], ...v } : v; }
const hwClass = hw => hw.kind === 'apple' ? 'apple' : hw.kind === 'tpu' || hw.kind === 'npu' ? 'tpu' : hw.unified ? 'unified' : 'gpu';

// Výkon na konkrétním HW (s.fill = průměrné zaplnění kontextu při generování, 0–1).
// units > 1 = cluster stejných strojů (pipeline parallel): paměť se sčítá, rychlost zůstává na úrovni jednoho stroje.
function perf(m, q, s, mem, hw, units = 1) {
  const usable = hw.mem * units * (hw.kind === 'apple' ? (s.wired ? 0.9 : 0.75) : 0.92);
  const sys = (hw.ram || 0) * units;
  let fit = 'ok', off = 0;
  if (!isFinite(mem.need)) fit = 'no';
  else if (mem.need > usable * 1e9) {
    const spare = Math.max(0, sys - (hw.kind === 'apple' ? hw.mem * units : 0)) * 0.85e9;
    if (hw.kind !== 'apple' && mem.need <= usable * 1e9 + spare && hw.offload !== false) {
      fit = 'off'; off = Math.min(0.97, (mem.need - usable * 1e9) / mem.W);
    } else fit = 'no';
  }
  const c = CAL[hwClass(hw)];
  const bw = hw.bw * 1e9 * c.eff * (hw.n > 1 ? CAL.tpEff : 1) * (units > 1 ? CAL.ppEff : 1);
  const cbw = (hw.cpubw || 60) * 1e9 * CAL.cpuEff;
  const fl = (hw.tf || 10) * 1e12 * CAL.flEff;
  const activeB = m.active * mem.bpw;
  const moe = m.E > 0 && m.k > 0;
  const kr = moe ? m.k / m.E : 0;
  const expertAll = moe ? Math.max(0, mem.W - activeB) : 0; // neaktivní experti (bajty)
  // režie na vrstvu a krok: spouštění kernelů, synchronizace tensor parallel
  const lay = (m.L || 32) * (c.lay + (hw.n > 1 ? CAL.tpLay : 0)) / 1000;
  const step = (N) => {
    const touched = moe ? 1 - (1 - kr) ** N : 0;
    const wRead = activeB + (moe ? expertAll * Math.max(0, touched - kr) / (1 - kr) : 0);
    const kvRead = N * (mem.perSeq * s.fill + m.linState); // průměrné zaplnění kontextu
    let tMem;
    if (fit === 'off') tMem = (wRead * (1 - off) + kvRead) / bw + wRead * off / cbw;
    else tMem = (wRead + kvRead) / bw;
    const tCmp = 2 * m.active * N / fl;
    return Math.max(tMem, tCmp) + lay;
  };
  const ttft = 2 * m.active * s.prompt / fl + (fit === 'off' ? mem.W * off / cbw : 0);
  return { fit, off, tps1: 1 / step(1), tpsAgg: s.users / step(s.users), ttft };
}

if (typeof module !== 'undefined') module.exports = { trimConfig, normalize, modelFromEntry, isUsableModel, quantSizes, memory, perf, QUANTS, weightBytes, CAL, setCal, hwClass };
