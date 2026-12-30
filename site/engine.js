// Calculator core: normalizes HF config.json and estimates memory and speed.
const KEEP = ['model_type','architectures','num_hidden_layers','n_layer','num_layers','hidden_size','d_model','num_attention_heads','num_key_value_heads','head_dim','qk_head_dim','global_head_dim','num_global_key_value_heads','kv_lora_rank','qk_rope_head_dim','qk_nope_head_dim','v_head_dim','sliding_window','use_sliding_window','layer_types','linear_attn_config','hybrid_override_pattern','num_kv_shared_layers','num_experts','n_routed_experts','num_local_experts','num_experts_per_tok','num_experts_per_token','top_k_experts','moe_topk','n_shared_experts','num_shared_experts','shared_expert_intermediate_size','moe_intermediate_size','intermediate_size','routed_expert_hidden_size','moe_latent_size','moe_shared_expert_intermediate_size','mlp_hidden_act','moe_layer_freq','mlp_layer_types','first_k_dense_replace','num_nextn_predict_layers','mtp_num_hidden_layers','max_position_embeddings','vocab_size','torch_dtype','dtype','quantization_config','compress_ratios','index_topk','index_head_dim','linear_num_value_heads','linear_num_key_heads','linear_key_head_dim','linear_value_head_dim','linear_conv_kernel_dim','mamba_num_heads','mamba_head_dim','ssm_state_size','enable_moe_block','full_attention_interval','sliding_window_pattern','attention_chunk_size','no_rope_layers','kv_source_layers','q_lora_rank','ngram_vocab_size_base','ple_embed_dim','loop_cycles','loop_layers','loop_swa_window','loop_start','mlp_only_layers','indexer_budget','indexer_head_dim','indexer_kv_heads','indexer_compress_ratio','transformers_version','vision_config','audio_config'];

const num = x => (typeof x === 'number' && isFinite(x) ? x : null);
const STR = new Set(['mlp_hidden_act', 'model_type', 'torch_dtype', 'dtype', 'transformers_version', 'hybrid_override_pattern']);
const BOOL = new Set(['use_sliding_window', 'enable_moe_block']);
const ARR = new Set(['architectures', 'layer_types', 'mlp_layer_types', 'moe_layer_freq', 'compress_ratios', 'no_rope_layers', 'kv_source_layers', 'mlp_only_layers']);
const str = v => typeof v === 'string' ? v.slice(0, 200) : null;

// Mistral native params.json (repos without config.json) -> HF config keys; values are sanitized by trimConfig afterwards.
function fromMistralParams(p) {
  const o = x => (x && typeof x === 'object' ? x : {});
  const moe = o(p.moe), dsa = o(p.dsa), gdp = o(p.gdp), q = o(p.quantization);
  const list = v => typeof v === 'string' ? v.split(',').map(Number) : undefined;
  return {
    model_type: 'mistral (params.json)', hidden_size: p.dim, num_hidden_layers: p.n_layers, num_attention_heads: p.n_heads,
    num_key_value_heads: p.n_kv_heads, head_dim: p.kv_lora_rank ? undefined : p.head_dim, intermediate_size: p.hidden_dim,
    vocab_size: p.vocab_size, max_position_embeddings: p.max_position_embeddings,
    kv_lora_rank: p.kv_lora_rank, q_lora_rank: p.q_lora_rank, qk_rope_head_dim: p.qk_rope_head_dim, qk_nope_head_dim: p.qk_nope_head_dim, v_head_dim: p.v_head_dim,
    n_routed_experts: moe.num_experts, num_experts_per_tok: moe.num_experts_per_tok, n_shared_experts: moe.num_shared_experts,
    moe_intermediate_size: moe.expert_hidden_dim, moe_latent_size: moe.expert_latent_dim, first_k_dense_replace: moe.first_k_dense_replace,
    index_topk: dsa.topk, index_head_dim: dsa.head_dim,
    hybrid_override_pattern: p.hybrid_layer_pattern, mlp_hidden_act: p.ffn_type === 'squared_relu' ? 'relu2' : undefined,
    mamba_num_heads: gdp.n_v_heads, mamba_head_dim: gdp.v_head_dim, ssm_state_size: gdp.qk_head_dim,
    kv_source_layers: list(o(p.kv_sharing).source_layers_str),
    quantization_config: p.quantization_config || (q.qformat_weight ? { quant_method: String(q.qformat_weight).split('_')[0] } : undefined),
    vision_config: p.vision_encoder
  };
}

// Inkling 2 (thinkingmachines): own names for the sliding layers and for the block of layers that runs several times -> the keys used below
function fromInkling(t) {
  const L = num(t.num_hidden_layers) || 0, loop = t.loop_config && typeof t.loop_config === 'object' ? t.loop_config : {}, local = new Set(t.local_layer_ids);
  const looped = num(loop.num_passes) > 1 && num(loop.core_end) > num(loop.core_start) && loop.core_start >= 0 && loop.core_end <= L;
  return {
    ...t, max_position_embeddings: t.max_position_embeddings ?? t.model_max_length, sliding_window: t.sliding_window_size,
    layer_types: Array.from({ length: Math.min(L, 1000) }, (_, i) => local.has(i) ? 'sliding_attention' : 'full_attention'),
    ...(looped ? { loop_start: loop.core_start, loop_layers: loop.core_end - loop.core_start, loop_cycles: loop.num_passes } : {})
  };
}

// Picks and type-sanitizes config fields: the config may come from anyone (pasted config.json, HF repository).
function trimConfig(cfg) {
  if (cfg && cfg.dim && cfg.n_layers && !cfg.hidden_size && !cfg.text_config) cfg = fromMistralParams(cfg);
  let T = cfg.text_config || cfg.llm_config || cfg.language_config || cfg.thinker_config?.text_config || cfg;
  if (Array.isArray(T.local_layer_ids)) T = fromInkling(T);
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
  // finite numbers only: the config may come from anyone (pasted config.json, HF repository)
  const g = (...ks) => { for (const k of ks) if (num(c[k]) != null) return c[k]; return null; };
  const L = g('num_hidden_layers', 'n_layer', 'num_layers') || 0;
  const h = g('hidden_size', 'd_model') || 0;
  const nH = g('num_attention_heads') || 1;
  const nKV = num(c.num_key_value_heads) > 0 ? c.num_key_value_heads : nH;
  let hd = num(c.head_dim) > 0 ? c.head_dim : (num(c.qk_head_dim) > 0 ? c.qk_head_dim : h / nH);
  let E = g('num_experts', 'n_routed_experts', 'num_local_experts') || 0;
  if (c.enable_moe_block === false) E = 0;
  const k = E ? Math.min(E, g('num_experts_per_tok', 'num_experts_per_token', 'top_k_experts', 'moe_topk') || 0) : 0;
  const shared = E ? (g('n_shared_experts', 'num_shared_experts') ?? (c.shared_expert_intermediate_size ? 1 : 0)) : 0;
  const mi = E ? (g('moe_intermediate_size') || g('intermediate_size') || 0) : 0;
  const eh = g('routed_expert_hidden_size', 'moe_latent_size') || h; // latent MoE: experts operate in a smaller dimension
  const mats = /relu2/.test(c.mlp_hidden_act || '') ? 2 : 3; // ReLU² MLP has 2 matrices, SwiGLU 3
  const mtp = g('num_nextn_predict_layers', 'mtp_num_hidden_layers') || 0;
  let moeL = 0;
  if (E) {
    if (Array.isArray(c.moe_layer_freq)) moeL = c.moe_layer_freq.filter(Boolean).length;
    else if (Array.isArray(c.mlp_layer_types)) moeL = c.mlp_layer_types.filter(x => x === 'sparse').length;
    else if (typeof c.hybrid_override_pattern === 'string') moeL = [...c.hybrid_override_pattern].filter(x => x === 'E').length;
    else moeL = L - (c.first_k_dense_replace || 0) - new Set((Array.isArray(c.mlp_only_layers) ? c.mlp_only_layers : []).filter(i => Number.isInteger(i) && i >= (c.first_k_dense_replace || 0) && i < L)).size;
    moeL = Math.max(0, moeL);
    moeL += mtp;
  }

  // Layer types
  let full = L, slide = 0, lin = 0, linKind = '', win = num(c.sliding_window) || 0, notes = [];
  const lac = c.linear_attn_config;
  if (lac && Array.isArray(lac.full_attn_layers)) {
    full = Math.min(L, lac.full_attn_layers.length); lin = L - full; linKind = 'kda';
  } else if (Array.isArray(c.layer_types)) {
    const lt = c.layer_types;
    full = lt.filter(x => /full|global|deepseek_sparse|indexed|^attention$/.test(x)).length;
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
  // layers reusing another layer's KV cache (Gemma 3n num_kv_shared_layers, Mistral Large 4 kv_source_layers)
  const kvShared = num(c.num_kv_shared_layers) || (Array.isArray(c.kv_source_layers) ? c.kv_source_layers.filter((x, i) => x !== i).length : 0);
  if (kvShared > 0 && L) {
    const f = (L - kvShared) / L; full = Math.round(full * f); slide = Math.round(slide * f);
  }

  // Looped transformer (GLM-5.4): a block of layers runs loop_cycles times with the same weights. The repeated passes read the KV cache
  // of the first pass and keep only a short window of their own (loop_swa_window; without it a full cache is assumed).
  const loop = num(c.loop_cycles) > 1 ? Math.min(L, Math.max(0, num(c.loop_layers) || 0)) * (Math.min(c.loop_cycles, 64) - 1) : 0; // extra layer passes
  const loopWin = num(c.loop_swa_window) || 0;
  // Inkling 2 Mini (loop_start is known): every pass keeps a KV cache of its own, of the same kind as the layer has, so the passes count as further layers
  let loopKv = loop;
  const attnL = full + slide; // layers with weights of their own
  if (loop && c.loop_start >= 0 && c.loop_start + c.loop_layers <= L && Array.isArray(c.layer_types)) {
    const extra = c.layer_types.slice(c.loop_start, c.loop_start + c.loop_layers), wide = extra.filter(x => /full/.test(x)).length, again = Math.min(c.loop_cycles, 64) - 1;
    full += wide * again; slide += (extra.length - wide) * again; loopKv = 0;
  }
  if (loop) notes.push(`Smyčková architektura: ${c.loop_layers} vrstev se pro každý token počítá ${c.loop_cycles}×, celkem ${L + loop} průchodů místo ${L}. Paměť na váhy se tím nemění${loopKv ? '' : ', každý průchod má ale vlastní KV cache'}, generování i zpracování promptu je pomalejší.`);

  // KV cache: elements per token per layer
  const mla = num(c.kv_lora_rank) > 0, dsa = num(c.index_topk) > 0;
  // Sparse attention: a small indexer scans the whole context, the full attention then reads only the selected tokens
  const topk = num(c.index_topk) || num(c.indexer_budget) || 0;
  const pos = (v, d) => num(v) > 0 ? v : d;
  const idx = dsa ? pos(c.index_head_dim, 128) / 2 : topk > 0 ? pos(c.indexer_kv_heads, 1) * pos(c.indexer_head_dim, 128) / Math.max(1, pos(c.indexer_compress_ratio, 1)) : 0; // indexer elements per token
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
    // DeepSeek V4: shared latent KV (head_dim) compressed by ratio r plus a sliding_window
    const r = c.compress_ratios.slice(0, L);
    const big = r.every(x => x === 0 || x >= 4);
    const inv = big ? r.reduce((s, x) => s + (x ? 1 / x : 0), 0) / r.length : (1 / 4 + 1 / 128) / 2;
    kvFull = hd; compress = { inv, win: win || 128 };
    full = L; slide = 0;
    notes.push(big ? 'KV cache komprimovaná (DeepSeek V4, poměry z configu)' : 'KV cache komprimovaná (DeepSeek V4.x) – poměr odhadnut');
  }

  // Linear-attention state per sequence (bytes, fp32)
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

  // Parameters
  let total = ov?.total ? ov.total * 1e9 : (st?.total || 0);
  const fileSize = st?.totalFileSize || 0;
  let active = null, activeSrc = 'config';
  const name = (id || '').split('/').pop();
  const ma = name.match(/[-_]A(\d+(?:\.\d+)?)B(?![a-z])/i) || name.match(/(\d+(?:\.\d+)?)B-\d+E\b/i);
  if (ma) { active = parseFloat(ma[1]) * 1e9; activeSrc = 'název'; }
  if (ov?.active) { active = ov.active * 1e9; activeSrc = ov.src || 'model card'; }
  if (!total) { total = estimateTotal({ L, h, nH, nKV, hd, E, shared, mi, eh, mats, moeL: moeL - mtp, full: attnL, slide: 0, lin, linKind, c }); notes.push('Počet parametrů odhadnut z configu'); }
  // n-gram embedding table: a few rows are looked up per token, so runtimes can keep it in host memory
  let ngram = ov?.ngram ? ov.ngram * 1e9 : (num(c.ngram_vocab_size_base) || 0) * (num(c.ple_embed_dim) || 0);
  if (!(ngram > 0 && ngram < total)) ngram = 0;
  if (active == null) {
    // active = all − inactive routed experts − MTP layers (unused during generation) − input embeddings (only 1 row is read)
    const expert = mats * eh * mi, emb = (c.vocab_size || 0) * h;
    active = E && k && mi ? Math.max(total * 0.02, total - ngram - (moeL - mtp) * (E - k) * expert - mtp * (E + shared) * expert - emb) : total - ngram;
  }
  if (num(c.ngram_vocab_size_base)) notes.push('Soubory obsahují i velkou tabulku n-gramových embeddingů a MTP vrstvy, proto má model víc parametrů, než uvádí název. Tabulka může na PC s kartou zůstat v systémové RAM bez ztráty rychlosti.');
  // some models use fewer layers to read the prompt than to generate
  const activeIn = ov?.activeIn ? ov.activeIn * 1e9 : active;
  const maxCtx = g('max_position_embeddings') || 32768;
  const dtype = c.quantization_config?.quant_method ? c.quantization_config.quant_method.toUpperCase() : (c.torch_dtype || c.dtype || 'bfloat16');

  return {
    id, L, h, nH, nKV, hd, E, k, shared, mi, moeL, full, slide, lin, linKind, win, loop, loopWin, loopKv, mla, dsa, topk: compress || !(topk > 0) ? 0 : topk, idx: Math.min(idx, kvFull), kvFull, kvSlide, compress,
    linState, total, active, activeIn, activeSrc, ngram, fileSize, maxCtx, dtype, notes,
    vision: !!c.vision_config, audio: !!c.audio_config, tv: c.transformers_version || null, type: c.model_type || '?'
  };
}

// Rough parameter count from config (only when safetensors metadata is missing). moeL excludes MTP layers.
function estimateTotal({ L, h, nH, nKV, hd, E, shared, mi, eh, mats, moeL, full, slide, lin, linKind, c }) {
  const V = c.vocab_size || 32000;
  const qk = nH * ((c.qk_nope_head_dim || 128) + (c.qk_rope_head_dim || 64));
  const attn = c.kv_lora_rank ? (c.q_lora_rank ? h * c.q_lora_rank + c.q_lora_rank * qk : h * qk) + h * (c.kv_lora_rank + (c.qk_rope_head_dim || 64)) + c.kv_lora_rank * nH * ((c.qk_nope_head_dim || 128) + (c.v_head_dim || 128)) + nH * (c.v_head_dim || 128) * h
    : h * nH * hd * 2 + h * nKV * hd * 2;
  const dense = mats * h * (c.intermediate_size || 4 * h);
  const moe = E ? mats * eh * mi * E + mats * h * (c.moe_shared_expert_intermediate_size || mi) * shared : 0;
  const p = typeof c.hybrid_override_pattern === 'string' ? [...c.hybrid_override_pattern] : null;
  // Nemotron-H: '*' attention, 'M' Mamba, 'E' MoE, '-' dense MLP – each character is one layer
  const nDense = p ? p.filter(x => x === '-').length : Math.max(0, L - moeL - (linKind === 'mamba' ? lin : 0));
  const nAttn = full + slide + (linKind === 'gdn' || linKind === 'kda' ? lin : 0);
  const nMamba = linKind === 'mamba' ? lin : 0;
  return nAttn * attn + nMamba * 6 * h * h + nDense * dense + moeL * moe + 2 * V * h;
}

// Quantizations: effective bits per weight
// gguf = llama.cpp quant name, mlx = bits of the MLX variant, repo = tag of the quantized repo (data/repos.json),
// vllm = format usable in vLLM/SGLang, need = required hardware support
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

// Actual file sizes of quantizations on HF (data/repos.json), keyed by quant id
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
// Catalog entry -> normalized model including actual quant file sizes
function modelFromEntry(e) {
  const m = normalize(e.c, e.st, e.id, e.ov);
  m.qs = quantSizes(e.r);
  return m;
}
const isUsableModel = m => m.L > 0 && m.h > 0;

function weightBytes(m, q) {
  if (m.qs?.[q.id]) return m.qs[q.id].b; // actual file size on HF
  if (q.id === 'native') return m.fileSize || m.total * 2;
  return m.total * q.bits / 8;
}

// Memory requirement for a scenario
function memory(m, q, s) {
  const W = weightBytes(m, q);
  const bpw = W / m.total; // bytes per parameter
  const kvB = s.kvBytes; // 2 fp16, 1 fp8, 0.56 q4
  const ctx = Math.min(s.ctx, m.maxCtx);
  let perSeq;
  if (m.compress) perSeq = m.full * m.kvFull * kvB * (ctx * m.compress.inv + Math.min(ctx, m.compress.win));
  else perSeq = (m.full * m.kvFull * ctx + m.slide * m.kvSlide * Math.min(ctx, m.win || ctx) + m.loopKv * m.kvSlide * Math.min(ctx, m.loopWin || ctx)) * kvB;
  const kvTotal = perSeq * s.users;
  const stateSeq = m.linState, state = stateSeq * s.users;
  const overhead = 1.0e9 + 0.06 * W;
  const kvPerTok = (m.full * m.kvFull + (m.win ? 0 : m.slide * m.kvSlide) + (m.loopWin ? 0 : m.loopKv * m.kvSlide)) * kvB;
  return { W, bpw, kvTotal, perSeq, state, stateSeq, overhead, need: W + kvTotal + state + overhead, ctx, kvPerTok };
}

// Calibration per software and hardware class: vllm = vLLM / SGLang / TensorRT-LLM on discrete GPUs, the others = llama.cpp / MLX.
// Time of one decode step for N concurrent users (all terms add up):
//   weights read / (bw · eff) + layers · lay + MoE layers · moeLay + linear-attention layers · linLay + MLA layers · mlaLay
//   + sparse-attention layers · dsaLay
//   + N · [KV / (bw · kvEff) + attention FLOPs / (tf · attD) + 2 · active / (tf · tok)] + synchronization between GPUs
// Weights read = active + phi · inactive experts touched by the N users, 1 − (1 − k/E)^(N^beta).
// Prompt processing per token: 2 · active / (tf · fl [· moeF]) + attention FLOPs at the average depth [· mlaE] / (tf · attE)
// Defaults; scripts/calibrate.js writes fitted values to data/calibration.json and the build embeds them in hardware.json (setCal).
const BASE = { eff: 0.8, lay: 0.05, kvEff: 0.85, attD: 0.055, moeLay: 0.03, linLay: 0.01, mlaLay: 0.01, dsaLay: 0, phi: 0.6, tok: 1, fl: 0.45, moeF: 0.35, attE: 0.12, mlaE: 1 };
const CAL = {
  gpu: { ...BASE }, unified: { ...BASE }, unifiedAmd: { ...BASE }, radeon: { ...BASE }, apple: { ...BASE }, tpu: { ...BASE, eff: 0.6 },
  // GPU synchronization: nv/pcie = ms per layer, nvN/pcieN = ms per layer and user, tpC = compute efficiency per doubling of GPUs,
  // tpP = the same for prompts, amdMoe = relative MoE speed of AMD MI300-class cards, amdNew = relative speed of MI350X / MI355X,
  // radeon = relative speed of Radeon cards
  vllm: { ...BASE, attD: 0.65, tok: 1.5, fl: 1, attE: 1.4, nv: 0.026, pcie: 0.055, nvN: 0.00025, pcieN: 0.0126, tpC: 0.8, amdMoe: 0.24, amdNew: 1, radeon: 1, tpP: 1 },
  beta: 0.95, ppEff: 0.8, cpuEff: 0.55
};
function setCal(c) { for (const [k, v] of Object.entries(c || {})) if (k in CAL) CAL[k] = typeof v === 'object' ? { ...CAL[k], ...v } : v; }
const isRadeon = hw => hw.vendor === 'amd' && !hw.unified && hw.bw / (hw.n || 1) < 2000; // Instinct accelerators have much faster HBM memory
const hwClass = hw => hw.kind === 'apple' ? 'apple' : hw.kind === 'tpu' || hw.kind === 'npu' ? 'tpu' : hw.unified ? (hw.vendor === 'amd' ? 'unifiedAmd' : 'unified') : isRadeon(hw) ? 'radeon' : 'gpu';

// Attention FLOPs for one new token when `depth` tokens are already in context (sliding layers see only their window)
// sparse = the layer reads only the tokens chosen by the indexer
const attnFlops = (m, depth, sparse = false) => 4 * m.nH * m.hd * (m.compress ? m.full * Math.min(depth, depth * m.compress.inv + m.compress.win)
  : m.full * (sparse && m.topk ? Math.min(depth, m.topk) : depth) + m.slide * Math.min(depth, m.win || depth) + m.loopKv * ((sparse && m.topk ? Math.min(depth, m.topk) : depth) + (m.loopWin ? Math.min(depth, m.loopWin) : 0)));

// Memory available to the model in bytes. Vendors state VRAM and unified memory in GiB; ecc = share left by inline ECC (L4, L40S, A10).
const GIB = 2 ** 30;
// Share of the memory that macOS 26 and newer lets the GPU use, by the size of the memory (Metal recommendedMaxWorkingSetSize in public logs of
// llama.cpp, Ollama, LM Studio and MLX: 17.76 of 24 GiB, 24.96 of 32, 37.44 of 48, 51.84 of 64, 107.52 of 128, 222.72 of 256, 464 of 512).
// No log for 96 GB, it gets the share of 64 GB. The limit can be raised (wired).
const macShare = gb => gb < 32 ? 0.74 : gb < 64 ? 0.78 : gb < 128 ? 0.81 : gb < 256 ? 0.84 : gb < 512 ? 0.87 : 0.906;
const usableBytes = (hw, units = 1, wired = false) => hw.mem * units * GIB * (hw.ecc || 1) * (hw.kind === 'apple' ? Math.max(macShare(hw.mem), wired ? 0.9 : 0) : 0.92);

// Software that would serve this quantization on this hardware: GGUF/MLX formats and offload run on llama.cpp or MLX
const engineOf = (q, hw, fit) => q.vllm && fit !== 'off' && hw.kind === 'gpu' && !hw.unified ? 'vllm' : 'llama';

// Users whose KV cache fits next to the weights (further requests wait in a queue)
const maxUsers = (mem, hw, units = 1, wired = false) => Math.max(0, Math.floor((usableBytes(hw, units, wired) - mem.W - mem.overhead) / (mem.perSeq + mem.stateSeq)));

// Speed-up from speculative decoding: medians of published pairs with and without it (docs/calibration.md), ordinary text.
// mtp = heads trained with the model, dflash2 = a separate draft model that proposes whole blocks. It fades with more users because the
// server is busy anyway, faster for MoE models, where every drafted token wakes other experts.
// range = interval of 80 % of the pairs around the median.
const SPEC = {
  mtp: { dense: { gain: 1.1, users: 10 }, moe: { gain: 0.4, users: 3 }, range: [0.8, 1.3] },
  dflash2: { dense: { gain: 1.9, users: 10 }, moe: { gain: 0.7, users: 1 }, range: [0.7, 1.8] }
};
const specOf = method => SPEC[method] || SPEC.mtp;
const specBoost = (m, N, method) => { const c = specOf(method)[m.E > 0 && m.k > 0 ? 'moe' : 'dense']; return 1 + c.gain / (1 + (N - 1) / c.users); };

// Linked machines. NVIDIA GB10 with vLLM or SGLang splits every layer (measured 1.5-1.8x on 2 units, about 3x on 4);
// Macs with Thunderbolt 5 (M4 Pro and Max, M3 Ultra and newer ones of these classes) do the same in MLX, with direct access to the memory of the others
// (RDMA, macOS 26.2). Measured on M5 Ultra: 1.7-1.8x on 2 and 2.6-3x on 4 for dense models, 1.25x and 1.5x for MoE (docs/calibration.md).
// Elsewhere the layers are divided among the machines, which adds memory but no speed: Macs with Thunderbolt 4, llama.cpp, or three Macs
// when the heads cannot be divided by three.
const TP_UNITS = 0.75; // bandwidth and compute grow with units^0.75
const TP_MAC = { dense: 0.8, moe: 0.5 };
const hasRdma = hw => hw.kind === 'apple' && /\bM(3 Ultra|([4-9]|\d\d) (Pro|Max|Ultra))\b/.test(hw.chip || hw.name || '');
const inMlx = q => q.id === 'native' || q.id === 'bf16' || q.id === 'q8' || q.id === 'q4'; // the other sizes exist only as GGUF
// Do linked Macs compute every layer together? mlx-lm divides the attention heads and the KV heads among the machines (or repeats few KV heads)
const macTensor = (m, q, hw, units) => units > 1 && hasRdma(hw) && inMlx(q) && m.nH % units === 0 && (m.mla || m.nKV % units === 0 || units % m.nKV === 0);
// Measured only on two and four M5 Ultra; for other chips and for three Macs the same gain is assumed
const tensorGuess = (m, q, hw, units) => macTensor(m, q, hw, units) && !(/\bM5 Ultra\b/.test(hw.chip || hw.name || '') && units !== 3);
const clusterSpeed = (m, q, hw, units) => units < 2 ? 1 : hw.unified && hw.vendor === 'nvidia' && q.vllm ? units ** TP_UNITS
  : macTensor(m, q, hw, units) && !hw.passOn ? units ** TP_MAC[m.E > 0 && m.k > 0 ? 'moe' : 'dense'] : CAL.ppEff;

// The n-gram table is only looked up, so it may stay outside the memory of the model when that is short: in system RAM next to a GPU,
// on the SSD of a Mac (oMLX; 4-8 % slower generation, prompts unchanged, measured on M5 Pro and M4 Max).
const SSD_TABLE = 0.95;
function perfTable(m, q, s, mem, hw, units = 1) {
  const table = m.ngram * mem.bpw; // bytes of the n-gram table
  const ssd = hw.kind === 'apple', ram = hw.kind === 'gpu' && !hw.unified && (hw.ram || 0) * units * GIB * 0.85 >= table;
  if (!table || !(ssd || ram)) return perfSplit(m, q, s, mem, hw, units);
  const without = { ...mem, W: mem.W - table, overhead: mem.overhead - 0.06 * table, need: mem.need - 1.06 * table };
  // further users push the table out, so they count as places already now
  if (mem.need <= usableBytes(hw, units, s.wired)) return { ...perfSplit(m, q, s, mem, hw, units), room: maxUsers(without, hw, units, s.wired) };
  const p = perfSplit({ ...m, ngram: 0 }, q, s, without, ssd ? { ...hw, slow: SSD_TABLE } : { ...hw, ram: hw.ram - table / GIB / units }, units);
  return p.fit === 'no' ? p : { ...p, [ssd ? 'tableOnSsd' : 'tableInRam']: table };
}
// Performance on given hardware. Scenario s: users, prompt (tokens), fill = average context fill during generation (0-1),
// out = answer length (when given, throughput includes processing the prompts of the other users), cached = share of the prompt in cache (0-1), spec = speculative decoding ('mtp', 'dflash2' or false).
// units > 1 = cluster of identical machines: memory adds up, speed follows clusterSpeed().
// Returns fit (ok | queue = only `active` users fit at once | off = weights partly in RAM | no), tps1 (one user alone), tpsAgg (all users in steady load), ttft (single request), prompt (its length, cut to the context of the model), ttftMax (all users at once, the last one),
// guess = the gain from linked Macs is assumed, not measured, and the intervals include the speed without it,
// room (users that fit at once in this layout), copies, and tableInRam / tableOnSsd (bytes of the n-gram table outside; of every copy, each has its own).
// Chooses between one instance over all GPUs and independent copies.
function perf(m, q, s, mem, hw, units = 1) {
  const whole = perfTable(m, q, s, mem, hw, units), n = hw.n || 1;
  // A model that fits on one GPU is better served by an independent copy on each of them (users divided among the copies)
  if (whole.fit !== 'no' && tensorGuess(m, q, hw, units)) {
    // the interval reaches down to the speed without the assumed gain (machines that only pass the layers on)
    const low = perfTable(m, q, s, mem, { ...hw, passOn: true }, units), down = (a, b) => a && b && [Math.min(a[0], b[0]), a[1]];
    return { ...whole, guess: true, range1: down(whole.range1, low.range1), rangeAgg: down(whole.rangeAgg, low.rangeAgg), rangeTtft: whole.rangeTtft && low.rangeTtft && [whole.rangeTtft[0], Math.max(whole.rangeTtft[1], low.rangeTtft[1])] };
  }
  if (n < 2 || units > 1 || hw.kind !== 'gpu' || s.engine) return whole;
  // every copy has its share of the system RAM: enough for its own n-gram table, weights do not move there
  const one = { ...hw, n: 1, mem: hw.mem / n, bw: hw.bw / n, tf: hw.tf / n, ram: (hw.ram || 0) / n, offload: false };
  const card = users => { const each = { ...s, users }; return perfTable(m, q, each, memory(m, q, each), one); };
  const few = Math.floor(s.users / n), extra = s.users - few * n; // `extra` cards have one user more than the others
  const copy = card(Math.ceil(s.users / n));
  if (copy.fit === 'no') return whole;
  const rest = extra && few ? card(few) : null, sum = k => (extra || n) * copy[k] + (rest ? (n - extra) * rest[k] : 0);
  const tpsAgg = sum('tpsAgg');
  // Copies with a queue must beat the split model with all its places taken, not only with the present users: otherwise a few more users
  // would switch back to the split model and the number of places would jump.
  let rival = whole.tpsAgg;
  if (whole.fit === 'ok' && copy.fit === 'queue' && isFinite(whole.room)) { const all = { ...s, users: whole.room }; rival = perfTable(m, q, all, memory(m, q, all), hw).tpsAgg; }
  // The higher total speed decides, also when some users have to wait for a free place: the queue then moves faster than everybody would
  // together on the split model. Equally fast (llama.cpp with one user): the copies are better, they can also take further requests.
  if ((whole.fit === 'ok' || whole.fit === 'queue') && tpsAgg < rival * (1 - 1e-9)) return whole;
  return { ...copy, tpsAgg, tpsGen: sum('tpsGen'), active: sum('active'), copies: n, tpsWhole: whole.fit === 'ok' ? whole.tpsAgg : 0, tpsFull: copy.tpsGen * n, room: copy.room * n, rangeAgg: copy.rangeAgg?.map(x => x * tpsAgg / copy.tpsAgg) };
}
// Everybody can be served at once, if need be by one model split across the GPUs instead of the faster copies with a queue
const holdsAll = p => p.fit === 'ok' || p.tpsWhole > 0;
// Users served at once before anybody has to wait. More than p.room or less where the faster layout changes with the number of users.
function placesOf(m, q, s, h, units, p) {
  if (p.fit === 'no' || !isFinite(p.room)) return 0;
  const at = users => { const x = { ...s, users }; return perf(m, q, x, memory(m, q, x), h, units); }, full = at(p.room);
  const n = full.active < p.room ? full.room : p.room, next = at(n + 1);
  return next.active > n && at(next.room).active === next.room ? next.room : n;
}
// One model instance over all GPUs of the machine
function perfSplit(m, q, s, mem, hw, units = 1) {
  const usable = usableBytes(hw, units, s.wired);
  let room = maxUsers(mem, hw, units, s.wired); // users whose KV cache fits
  let fit = 'ok', off = 0, N = s.users; // N = users served at once
  if (!isFinite(mem.need)) fit = 'no';
  else if (mem.need > usable && room > 0) { fit = 'queue'; N = room; } // the rest waits
  else if (mem.need > usable) {
    const spare = hw.kind === 'apple' ? 0 : (hw.ram || 0) * units * GIB * 0.85; // on Macs system RAM is the same memory
    // only weights can move to RAM (at most 97 %); the KV cache and the runtime reserve stay in VRAM and limit the users
    const fixedB = mem.W + mem.overhead, seq = mem.perSeq + mem.stateSeq;
    if (spare && hw.offload !== false) room = Math.max(0, Math.floor((Math.min(usable + spare, usable + 0.97 * mem.W) - fixedB) / seq));
    if (room > 0) { fit = 'off'; N = Math.min(N, room); off = Math.max(0, (fixedB + N * seq - usable) / mem.W); }
    else fit = 'no';
  }
  const engine = s.engine || engineOf(q, hw, fit), V = CAL.vllm, n = hw.n || 1;
  const c = engine === 'vllm' ? V : CAL[hwClass(hw)];
  const moe = m.E > 0 && m.k > 0, split = engine === 'vllm' || hw.kind === 'tpu' || hw.kind === 'npu';
  // vLLM splits every layer across the GPUs (tensor parallel); llama.cpp puts whole layers on them, so they work one after another
  const amd = engine !== 'vllm' || hw.vendor !== 'amd' ? 1 : isRadeon(hw) ? V.radeon : hw.bw / n >= 7000 ? V.amdNew : moe ? V.amdMoe : 1;
  const bw = hw.bw * 1e9 * amd / (split ? 1 : n) * clusterSpeed(m, q, hw, units);
  const tf = (hw.tf || 10) * 1e12 * amd * (split ? V.tpC ** Math.log2(n) : 1 / n) * Math.max(1, clusterSpeed(m, q, hw, units));
  const cbw = (hw.cpubw || 60) * 1e9 * CAL.cpuEff;
  const activeB = m.active * mem.bpw, kr = moe ? m.k / m.E : 0;
  const inactiveB = moe ? Math.max(0, mem.W - activeB - m.ngram * mem.bpw) : 0; // inactive experts (bytes)
  const L = (m.L || 32) + m.loop, passes = L / (m.L || 32), pcie = hw.link === 'pcie', sync = split && n > 1;
  const fixed = (L * (c.lay + (sync ? (pcie ? V.pcie : V.nv) : 0)) + (moe ? (m.moeL + m.loop) * c.moeLay : 0) + m.lin * c.linLay + (m.mla || m.compress ? L * c.mlaLay : 0) + (m.dsa ? L * (c.dsaLay || 0) : 0)) / 1000;
  const depth = mem.ctx * s.fill;
  // Sparse attention reads the selected tokens and the small keys of the indexer, not the whole cache. Only vLLM and SGLang are known to profit:
  // MLX does with Qwen4, llama.cpp gets slower with longer context even more than without it (docs/calibration.md).
  const sparse = engine === 'vllm' && m.topk > 0 && depth > m.topk;
  const unread = sparse ? m.full * s.kvBytes * ((m.kvFull - (m.dsa ? m.idx : 0)) * (depth - m.topk) - (m.dsa ? 0 : m.idx * depth)) : 0;
  const reread = m.loopWin ? m.loopKv * m.kvFull * s.kvBytes * (sparse ? Math.min(depth, m.topk) : depth) : 0; // repeated passes read the cache of the first one again
  const perUser = (mem.perSeq * s.fill - unread + reread + m.linState) / (bw * c.kvEff) + attnFlops(m, depth, sparse) / (tf * c.attD) + 2 * m.active * passes / (tf * c.tok)
    + (sync ? L * (pcie ? V.pcieN : V.nvN) / 1000 : 0);
  const step = N => {
    const touched = moe ? Math.max(0, 1 - (1 - kr) ** (N ** CAL.beta) - kr) / (1 - kr || 1) : 0;
    const wRead = (activeB + inactiveB * touched * c.phi) * passes;
    return ((fit === 'off' ? wRead * (1 - off) / (bw * c.eff) + wRead * off / cbw : wRead / (bw * c.eff)) + N * perUser + fixed) / (hw.slow || 1);
  };
  const prompt = Math.min(s.prompt, m.maxCtx);
  const tfP = tf * (split && n > 1 ? (V.tpP ?? 1) ** Math.log2(n) : 1); // prompts gain less from more GPUs than generation
  const mid = prompt * (1 + (s.cached || 0)) / 2;
  const perToken = 2 * m.activeIn * passes / (tfP * c.fl * (moe ? c.moeF : 1)) + attnFlops(m, mid, engine === 'vllm') * (m.activeIn / m.active) * (m.mla || m.compress ? c.mlaE ?? 1 : 1) / (tfP * c.attE); // the uncached rest is at the end of the prompt
  const prefill = prompt * (1 - (s.cached || 0)) * perToken + (fit === 'off' ? mem.W * off * passes / cbw : 0);
  const boost = n => s.spec && fit !== 'off' ? specBoost(m, n, s.spec) : 1; // with weights in RAM the gain is not predictable
  const gen = step(N) / boost(N), tpsAgg = N / (gen + (s.out ? N * prefill / s.out : 0));
  // last request of a burst: its own batch of prompts, plus the queue when not everybody fits at once
  const ttftMax = N * prefill + (s.users > N ? (s.users - N) * (s.out || 500) / tpsAgg : 0);
  // tpsGen = generation only, tpsAgg includes the time spent on prompts of the other users
  // interval in which 80 % of published measurements fell (see scripts/calibrate.js); null = no data for this kind of machine.
  // Speculative decoding adds its own spread.
  const wide = specOf(s.spec).range, spread = (r, v, n) => r && fit !== 'off' ? [v * r[0] * (boost(n) > 1 ? wide[0] : 1), v * r[1] * (boost(n) > 1 ? wide[1] : 1)] : null;
  const pr = fit !== 'off' && c.rangePrompt;
  return { rangeTtft: pr ? [prefill / pr[1], prefill / pr[0]] : null, range1: spread(c.range, boost(1) / step(1), 1), rangeAgg: spread(s.users > 1 ? c.rangeMulti : c.range, tpsAgg, N), fit, off, engine, tps1: boost(1) / step(1), tpsGen: N / gen, tpsAgg, prompt, ttft: prefill, ttftMax, active: N, room };
}

// ---- Choosing a quantization and the number of machines ----
const runsVllm = h => h.kind === 'gpu' && !(h.vendor === 'amd' && !h.rocm);
// Weights published in FP8 or a 4-bit format, not in BF16
const isPacked = m => m.fileSize > 0 && m.fileSize < m.total * 1.5;
// Can this quantization of the model actually run on this hardware?
function fmtSupported(q, h, m) {
  // TPU v5e and v6e have no FP8 arithmetic (Google lists the same speed as for BF16), TPU7x has; packed native weights need it
  if (h.kind === 'tpu' || h.kind === 'npu') return q.id === 'bf16' || (q.id === 'native' ? !isPacked(m) || !!h.fp8 : q.id === 'fp8' && !!h.fp8);
  if (h.kind === 'apple' || (h.vendor === 'amd' && !h.rocm)) return !q.vllm || q.id === 'native' || q.id === 'bf16';
  return q.need !== 'fp4' || !!h.fp4;
}
// vLLM and SGLang keep the KV cache in FP8 at best
const kvScen = (q, s) => q.vllm ? { ...s, kvBytes: Math.max(1, s.kvBytes) } : s;
// Smallest cluster of up to `max` machines that holds everybody. When none does: a single machine if it runs at all,
// otherwise the cluster serving the most users at once. allowed(units) = false stops at the budget.
function pickUnits(m, q, s, mem, h, max = h.maxUnits || 1, allowed = () => true) {
  let best = null;
  for (let u = 1; u <= max; u++) {
    if (u > 1 && !allowed(u)) break;
    const p = perf(m, q, s, mem, h, u);
    if (holdsAll(p)) return { h, u, p };
    if (u === 1 || (best.p.fit === 'no' || best.u > 1) && p.fit === 'queue' && p.active > (best.p.fit === 'no' ? 0 : best.p.active)) best = { h, u, p };
  }
  return best;
}
// Quantizations worth offering for a model on this machine: the published files (Q8 and Q4 as an estimate when none of them runs here),
// nothing bigger than the native weights. Natively quantized weights (FP8, MXFP4) need vLLM; elsewhere their GGUF or MLX version is used.
function quantChoices(m, h) {
  const size = weightBytes(m, QUANTS[0]), chip = h.kind === 'tpu' || h.kind === 'npu', known = QUANTS.some(q => m.qs?.[q.id] && fmtSupported(q, h, m));
  const native = fmtSupported(QUANTS[0], h, m) && (!isPacked(m) || runsVllm(h) || chip);
  return QUANTS.filter(q => q.id === 'native' ? native : fmtSupported(q, h, m) && (q.id === 'bf16' && chip ? isPacked(m) && !h.fp8 // unpacked to BF16 where the chip cannot compute in FP8
    // a conversion of about the same size as usable native weights is no more precise, only slower (Q8 of an FP8 model)
    : (known ? !!m.qs[q.id] : q.id === 'q8' || q.id === 'q4') && weightBytes(m, q) <= size * (native ? 0.95 : 1.05)));
}
// The best quantization of a model for a machine: the most precise one that reaches the target speed, otherwise the fastest one
// with at least about 4 bits per weight; lower precision only when nothing better fits. Returns { q, mem, h, u, p } or null when nothing runs.
function bestQuant(m, s, h, target, max = h.maxUnits || 1) {
  const all = quantChoices(m, h).map(q => { const sc = kvScen(q, s), mem = memory(m, q, sc); return { q, mem, ...pickUnits(m, q, sc, mem, h, max) }; }).filter(r => r.p.fit !== 'no');
  const good = r => r.mem.W * 8 / m.total >= 4, by = f => (a, b) => f(b) - f(a);
  const pick = (test, f) => all.filter(test).sort(by(f))[0];
  const size = r => r.mem.W, speed = r => r.p.tps1;
  return pick(r => holdsAll(r.p) && good(r) && speed(r) >= target, size) || pick(r => holdsAll(r.p) && good(r), speed)
    || pick(r => r.p.fit === 'queue' && good(r), r => r.p.active) || pick(r => holdsAll(r.p), size)
    || pick(r => r.p.fit === 'queue', r => r.p.active) || pick(good, speed) || pick(() => true, size) || null;
}

// ---- Prices and costs ----
// cs = cost inputs: rate, vat, hours (operation per month), amort (months), kwh, tin / tout (million input / output tokens per month),
// cached (share of the prompt in cache), commit (years of commitment for rented machines, 0 = none),
// peak (requests in the busiest hour as a multiple of the average hour of operation)
const VAT = 1.21;
// Convert to CZK with or without VAT as selected. incl = the data price includes VAT (Apple, shops), otherwise it excludes it (cloud, API).
const netKc = (cs, amount, cur, incl) => amount * (cur === 'CZK' ? 1 : cs.rate[cur]) * (incl === cs.vat ? 1 : incl ? 1 / VAT : VAT);
// Share of the operating hours a machine is busy with the monthly volume; over 1 = it cannot deliver it.
// p.prompt = tokens of the prompt that p.ttft belongs to: at most the context of the model, so it may be shorter than s.prompt.
// Copies of the model on several GPUs count all (p.tpsFull): requests above the entered number of users go to the idle ones.
// Returns { load, reading }: reading = the part of the busy time spent on prompts, which draws more power than generating.
function busyShare(cs, p, s) {
  const gen = cs.tout * 1e6 / (p.tpsFull ?? p.tpsGen), prompts = cs.tin * 1e6 * p.ttft / (p.prompt ?? s.prompt) / (p.copies || 1);
  return { load: (gen + prompts) / (cs.hours * 3600), reading: prompts / (gen + prompts) || 0 };
}
// Purchase and monthly cost: owned = depreciation + electricity (h.watt while generating, h.wattIn while reading prompts, h.idle otherwise),
// rental = monthly fee or hourly rate + setup fee, or the price with a commitment when it is chosen and cheaper (paid also when switched off)
function monthly(cs, h, units, load = 1, reading = 0) {
  if (h.buy) {
    const buy = netKc(cs, h.buy, 'CZK', h.buyVat) * units, idle = h.idle ?? h.watt, busy = h.watt + ((h.wattIn ?? h.watt) - h.watt) * reading;
    const power = netKc(cs, (idle + (busy - idle) * Math.min(1, load)) * units * cs.hours / 1000 * cs.kwh, 'CZK', true);
    return { buy, power, month: buy / cs.amort + power };
  }
  const r = h.rent, free = Math.min(r.month ?? Infinity, r.hour ? r.hour * cs.hours : Infinity) + (r.setup || 0) / cs.amort;
  const bound = cs.commit && r['c' + cs.commit] || Infinity; // CZK conversion below; c1, c3 = monthly price with a 1- or 3-year commitment
  return { month: netKc(cs, Math.min(free, bound) * units, r.cur, false), ...(bound < free ? { committed: cs.commit } : {}) };
}
// Hosted API: cached input is billed at its own price where the provider publishes one
const apiPrice = (cs, a) => netKc(cs, cs.tin * (a.pin * (1 - (cs.cached || 0)) + (a.pcache ?? a.pin) * (cs.cached || 0)) + cs.tout * a.pout, a.cur, false);
// Cost of 1M output tokens including the prompts belonging to them; an overloaded machine delivers only a part of the volume
const costPer1M = (month, cs, load = 0) => cs.tout > 0 ? month / (cs.tout / Math.max(1, load)) : null;
// Machines needed so that even the busiest hour is served without a growing queue; load = average busy share of one
const machinesFor = (cs, load) => Math.max(1, Math.ceil(load * (cs.peak || 1) - 1e-9));
// Monthly cost when the volume is k times the entered one: API grows with it, machines are added when the volume needs them
function costAt(cs, r, k) {
  if (r.api) return r.month * k;
  const n = machinesFor(cs, r.load * k);
  return monthly(cs, r.h, r.u * n, r.load * k / n, r.reading).month;
}
// Compares two cost curves over the same volumes: spans [first, last index] where a costs at most as much as b.
// There may be several, the curves jump whenever a machine is added.
function cheaperSpans(a, b) {
  const spans = [];
  a.forEach((v, i) => { if (v > b[i]) return; const last = spans.at(-1); if (last?.[1] === i - 1) last[1] = i; else spans.push([i, i]); });
  return spans;
}

if (typeof module !== 'undefined') module.exports = { fmtSupported, kvScen, pickUnits, quantChoices, bestQuant, trimConfig, normalize, modelFromEntry, isUsableModel, quantSizes, memory, perf, QUANTS, weightBytes, usableBytes, macShare, attnFlops, maxUsers, holdsAll, placesOf, engineOf, specBoost, macTensor, hasRdma, CAL, setCal, hwClass, netKc, busyShare, monthly, apiPrice, costPer1M, machinesFor, costAt, cheaperSpans };
