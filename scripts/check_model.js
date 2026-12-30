// Plausibility checks of one catalog entry. The build leaves out models that fail and reports them (see build.js).
const E = require('../site/engine.js');
const Q = id => E.QUANTS.find(q => q.id === id);
const S = { ctx: 32768, users: 1, kvBytes: 2, prompt: 4000, fill: 0.5 };

// Returns a list of reasons why the entry cannot be trusted (empty = fine)
module.exports = function problems(e) {
  const m = E.modelFromEntry(e), out = [];
  if (!E.isUsableModel(m)) return ['config without layer count or hidden size'];
  const B = x => (x / 1e9).toFixed(1) + 'B';
  if (!(m.total > 1e8)) out.push(`parameter count ${B(m.total)}`);
  if (!(m.active > 0 && m.active <= m.total)) out.push(`active parameters ${B(m.active)} of ${B(m.total)}`);
  const layers = m.full + m.slide + m.lin - (m.loop - m.loopKv); // passes with a cache of their own count as layers
  if (!(layers > 0 && layers <= m.L)) out.push(`layer types ${m.full}+${m.slide}+${m.lin} do not add up to ${m.L}`);
  const mem = E.memory(m, Q('q4'), S);
  if (!(mem.kvTotal + m.linState > 0)) out.push('no KV cache');
  const need = ['q4', 'q8', 'bf16'].map(id => E.memory(m, Q(id), S).need);
  if (!need.every(isFinite)) out.push('memory is not a number');
  else if (!(need[0] < need[1] * 1.02 && need[1] < need[2] * 1.02)) out.push(`memory Q4/Q8/BF16 is not increasing (${need.map(x => (x / 1e9).toFixed(0)).join('/')} GB)`);
  // without safetensors metadata the parameter count is estimated from the config: compare it with the size in the name
  const name = e.id.split('/').pop().match(/(?:^|-)(\d+(?:\.\d+)?)([BT])(?=-|$)/i);
  if (!e.st?.total && !e.ov?.total && name) {
    const named = parseFloat(name[1]) * (/t/i.test(name[2]) ? 1e12 : 1e9);
    if (Math.abs(m.total / named - 1) > 0.1) out.push(`estimated ${B(m.total)} differs from the name`);
  }
  return out;
};
