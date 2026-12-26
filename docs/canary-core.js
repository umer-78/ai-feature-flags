// flags/canary.py and the bucketing of flags/core.py, in the browser: same hash, same stages, same always-valid
// test, same check interval and minimum sample. tests/test_browser_canary.py feeds the same requests to both.
export const TAU = 0.05, MIN_N = 20, BUCKETS = 10_000;

// ---- which users: sha256(flag:user) mod 10,000 ----
const K = [], H0 = [];
for (let n = 2; K.length < 64; n++) { let prime = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { prime = false; break; } if (prime) { if (H0.length < 8) H0.push((Math.sqrt(n) * 2 ** 32) | 0); K.push((Math.cbrt(n) * 2 ** 32) | 0); } }
export function sha256(text) {
  const bytes = new TextEncoder().encode(text), len = bytes.length, words = new Int32Array((((len + 8) >> 6) + 1) * 16), h = Int32Array.from(H0), w = new Int32Array(64);
  for (let i = 0; i < len; i++) words[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
  words[len >> 2] |= 0x80 << (24 - (len % 4) * 8);
  words[words.length - 1] = len * 8;
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < words.length; o += 16) {
    for (let i = 0; i < 64; i++) w[i] = i < 16 ? words[o + i] : ((rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10)) + w[i - 7] + (rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 16]) | 0;
    let [a, b, c, d, e, f, g, q] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (q + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0, t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      q = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, q].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
  }
  return h;
}
export function bucket(flag, user) {      // the hash's first 8 bytes as a big-endian integer, mod 10,000
  const h = sha256(`${flag}:${user}`);
  return Number(((BigInt(h[0] >>> 0) << 32n) | BigInt(h[1] >>> 0)) % BigInt(BUCKETS));
}
const matches = (cond, user, attrs) => Object.entries(cond).every(([k, want]) => [want].flat().includes(k === 'user' ? user : attrs[k]));
export function evaluate(flag, user, attrs = {}, percent = 0) {      // [variant, reason]
  if (!flag.enabled) return ['control', 'flag off'];
  const i = flag.rules.findIndex((r) => matches(r.if, user, attrs));
  if (i >= 0) return [flag.rules[i].serve, `rule ${i}`];
  return [bucket(flag.name, user) < Math.round((percent * BUCKETS) / 100) ? 'candidate' : 'control', `rollout ${percent}%`];
}

// ---- how sure: a one-sided mixture likelihood ratio, valid however often it is checked ----
function erfc(x) {                          // Numerical Recipes' erfcc: fractional error under 1.2e-7, tails included
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const ndtr = (z) => 0.5 * erfc(-z / Math.SQRT2), logNdtr = (z) => (z < -20 ? -0.5 * z * z - Math.log(-z) - 0.5 * Math.log(2 * Math.PI) + Math.log(1 - 1 / z ** 2 + 3 / z ** 4 - 15 / z ** 6) : Math.log(ndtr(z)));
export function evidence([[n0, s0, q0], [n1, s1, q1]], tolerance = 0) {
  if (n0 < MIN_N || n1 < MIN_N) return { llr: -Infinity, p: 1, d: 0 };
  const mean = (s0 + s1) / (n0 + n1), v = ((q0 + q1) / (n0 + n1) - mean * mean) * (1 / n0 + 1 / n1);
  if (!(v > 1e-12)) return { llr: -Infinity, p: 1, d: 0 };
  const d = s1 / n1 - s0 / n0, t2 = TAU * TAU, x = d + tolerance;
  return { llr: 0.5 * Math.log(v / (v + t2)) + (t2 * x * x) / (2 * v * (v + t2)) + Math.LN2 + logNdtr((-x * TAU) / Math.sqrt(v * (v + t2))), p: ndtr(x / Math.sqrt(v)), d };
}

export class Canary {
  constructor({ stages = [1, 5, 25, 50], stage_requests = 20_000, segments = [], alpha = 0.05, tolerance = 0.02, check_every = 50, method = 'always_valid' } = {}) {
    Object.assign(this, { stages, stage_requests, segments, alpha, tolerance, check_every, method, state: 'running', stage: 0, seen: 0, reason: '', fired: [], log: [] });
    this.guardrails = ['overall', ...segments];
    this.counts = this.guardrails.map(() => [[0, 0, 0], [0, 0, 0]]);
    this.index = new Map(segments.map((s, i) => [s, i + 1]));
  }
  get percent() { return this.state === 'running' ? this.stages[this.stage] : this.state === 'promoted' ? 100 : 0; }
  get line() { return Math.log(this.guardrails.length / this.alpha); }
  // one scored request: arm 0 control, 1 candidate; score from 0 to 1
  record(arm, score, segment) {
    if (this.state !== 'running') return this.state;
    const g = this.index.get(segment);
    for (const row of g ? [this.counts[0], this.counts[g]] : [this.counts[0]]) { const c = row[arm]; c[0] += 1; c[1] += score; c[2] += score * score; }
    if (++this.seen % this.check_every === 0) this.check();
    if (this.state === 'running' && this.seen === (this.stage + 1) * this.stage_requests) {
      this.stage += 1;
      const done = this.stage === this.stages.length;
      if (done) this.state = 'promoted';
      this.log.push({ at: this.seen, event: done ? 'promoted to 100%' : `stage ${this.stages[this.stage]}%` });
    }
    return this.state;
  }
  look() { return this.counts.map((c) => evidence(c, this.tolerance)); }
  check() {
    const m = this.guardrails.length, ev = this.look(), hit = ev.map((e) => (this.method === 'naive' ? e.p < this.alpha / m : e.llr >= this.line));
    if (!hit.some(Boolean)) return;
    this.state = 'rolled_back';
    this.fired = this.guardrails.filter((_, i) => hit[i]);
    this.reason = this.guardrails.flatMap((g, i) => (hit[i] ? [`${g} ${ev[i].d >= 0 ? '+' : ''}${(100 * ev[i].d).toFixed(1)} points`] : [])).join(', ');
    this.log.push({ at: this.seen, event: `rolled back: ${this.reason}` });
  }
}

// ---- traffic: a question drawn from the counts of how each version did, a user drawn from the population ----
export function random(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function traffic(tasks, buckets, seed) {
  const kinds = tasks.flatMap((t) => [['both', 1, 1], ['broke', 1, 0], ['fixed', 0, 1], ['neither', 0, 0]].map(([k, old, now]) => ({ task: t.task, old, now, w: t[k] }))).filter((x) => x.w > 0), rnd = random(seed);
  let total = 0;
  const cum = kinds.map((x) => (total += x.w));
  return () => { const r = rnd() * total; let lo = 0, hi = cum.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] > r) hi = mid; else lo = mid + 1; } const user = Math.floor(rnd() * buckets.length); return { ...kinds[lo], user, bucket: buckets[user] }; };
}
