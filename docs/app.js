import { $, esc, fail, int, legend, load, pct, put, seg, select, table, xy } from './kit.js';
import { BUCKETS, Canary, bucket, evaluate, traffic } from './canary-core.js';

const FLAG = 'answer-model', STAGES = [1, 5, 25, 50], PER = 20_000, HORIZON = 80_000, FLOOR = -4, POINT = 400, CROWD = 1000;
const live = (globalThis.fxLive ||= {}), dataReady = load();
const buckets = Uint16Array.from({ length: 20_000 }, (_, i) => bucket(FLAG, `u${i}`));     // the bench's population
live.users = [...buckets.slice(0, CROWD)];
live.asks = [];
live.ready = dataReady.then(() => {}, () => {});

const TASK = { gsm8k: 'School maths', legalbench: 'Legal', math: 'Hard maths', mmlu: 'General knowledge', openbookqa: 'Science', medqa: 'Medical' };
const NAME = (id) => id.replace(/-instruct|-turbo/g, '').replace(/-(\d{4})-(\d\d)-(\d\d)$/, ' ($1-$2-$3)').replace(/^gpt-/, 'GPT-').replace(/-(?=[a-z\d])/g, ' ').replace(/^GPT /, 'GPT-').replace(/(^|\s)([a-z])/g, (m, x, y) => x + y.toUpperCase()).replace(/(\d)b\b/g, '$1B').replace(/\((\d+) (\d+) (\d+)\)/, '($1-$2-$3)');
const nice = (t) => TASK[t] || (t === 'overall' ? 'Overall' : t);

try {
  const { summary, pairs } = await dataReady;
  const find = (c) => pairs.findIndex((p) => p.candidate === c), size = (t) => t.both + t.broke + t.fixed + t.neither;
  const drop = (p) => { const n = p.tasks.reduce((a, t) => a + size(t), 0), e = p.tasks.reduce((a, t) => a + t.broke - t.fixed, 0); return e / n; };
  const state = { pair: pairs[find('gemini-1.5-flash-002')], guard: true, tol: 0.02, seed: 1, speed: 6000, all: false, paused: false };
  let sim = null, raf = 0, last = 0;

  // ---- a rollout ----
  function start(changes = {}) {
    Object.assign(state, { all: false, paused: false }, changes);
    put($('#pause'), 'Pause'); $('#pause').setAttribute('aria-pressed', 'false');
    const p = state.pair, c = new Canary(state.all ? { stages: [100], stage_requests: HORIZON, tolerance: 1, segments: [] } : { stages: STAGES, stage_requests: PER, tolerance: state.tol, segments: state.guard ? p.tasks.map((t) => t.task) : [] });
    sim = live.sim = { c, all: state.all, next: traffic(p.tasks, buckets, state.seed), served: 0, extra: 0, hist: c.guardrails.map(() => []), at: null };
    $('#log').innerHTML = '';
    logged = 0;
    cancelAnimationFrame(raf);
    last = 0;
    raf = requestAnimationFrame(frame);
    draw();
  }
  function step(n) {
    const { c } = sim;
    for (let k = 0; k < n && c.state === 'running'; k++) {
      const q = sim.next(), arm = q.bucket < c.percent * 100 ? 1 : 0;
      if (arm) { sim.served++; sim.extra += q.old - q.now; }
      if (q.user < CROWD && live.asks.length < 60) live.asks.push([q.user, arm && q.old > q.now]);
      c.record(arm, arm ? q.now : q.old, q.task);
      if (c.seen % POINT === 0 || c.state === 'rolled_back') c.look().forEach((e, g) => sim.hist[g].push({ x: c.seen, y: Math.max(FLOOR, Math.min(c.line + 3, e.llr)) }));
    }
  }
  let owed = 0;
  function frame(now) {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
    last = now;
    if (!state.paused && !document.hidden) { owed += dt * state.speed; const n = Math.floor(owed); owed -= n; step(n); draw(); }
    if (sim.c.state === 'running') raf = requestAnimationFrame(frame); else end();
  }
  const COLORS = ['var(--text)', 'var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
  let logged = 0;
  function draw() {
    const { c } = sim, back = c.state === 'rolled_back';
    put($('#hOn b'), `${c.percent}%`); $('#hOn').className = back ? 'bad' : c.state === 'promoted' ? 'good' : '';
    put($('#hBad b'), int(sim.extra)); $('#hBad').className = sim.extra > 0 ? 'bad' : sim.extra < 0 ? 'good' : '';
    put($('#hBadNote'), sim.extra < 0 ? 'wrong answers (fewer)' : 'extra wrong answers');
    put($('#hSeen b'), int(c.seen));
    if (sim.all) return;
    $('#stages').innerHTML = [...STAGES, 100].map((p, i) => { const at = c.state === 'promoted' ? STAGES.length : c.stage; return `<span class="step ${i < at ? 'done' : i === at ? (back ? 'back' : 'on') : ''}">${p}%${i === at && c.state === 'running' ? `<i style="width:${(100 * (c.seen % PER)) / PER}%"></i>` : ''}</span>`; }).join('');
    const top = c.line, series = c.guardrails.map((g, i) => ({ name: nice(g), color: COLORS[i % COLORS.length], width: i ? 1.8 : 2.8, points: sim.hist[i].length ? sim.hist[i] : [{ x: 0, y: FLOOR }] }));
    xy($('#ev'), {
      label: 'Evidence that the new version is worse, by requests', height: 280, series, marginRight: 20, tip: c.state !== 'running',
      x: { min: 0, max: Math.min(STAGES.length, c.stage + 1) * PER, fmt: (v) => (v ? `${v / 1000}k` : '0'), label: 'requests' },
      y: { min: FLOOR, max: top + 3, fmt: () => '', label: 'evidence it is worse' }, hline: { y: top, label: 'roll back' },
      bands: STAGES.slice(0, c.stage + 1).map((p, i) => ({ x0: i * PER, x1: (i + 1) * PER, label: `${p}%`, color: i % 2 ? 'color-mix(in srgb, var(--accent) 6%, transparent)' : 'transparent' })),
      vline: back ? { x: c.seen, label: `rolled back at ${int(c.seen)}` } : null,
    });
    if (!$('#evKey').dataset.k || $('#evKey').dataset.k !== c.guardrails.join()) { $('#evKey').dataset.k = c.guardrails.join(); legend($('#evKey'), series); }
    for (; logged < c.log.length; logged++) { const l = c.log[logged]; $('#log').insertAdjacentHTML('afterbegin', `<li><b>${int(l.at)}</b> ${esc(l.event.replace(/^stage (\d+)%/, 'Nothing wrong so far, so $1% of users get it').replace('promoted to 100%', 'Every stage passed, so everyone gets it').replace(/^rolled back: /, 'Rolled back: ').replace(/\b(gsm8k|legalbench|math|mmlu|openbookqa|overall)\b/g, (t) => nice(t).toLowerCase()))}</li>`); }
    if (c.state === 'running') put($('#say'), `${NAME(state.pair.base)} to ${NAME(state.pair.candidate)}. Released to ${c.percent}% of users, checked every 50 requests.`);
  }
  function end() {
    draw();
    const { c } = sim, d = Math.round(HORIZON * drop(state.pair)), who = NAME(state.pair.candidate);
    put($('#say'), sim.all ? `${who} went to everyone at once: ${sim.extra >= 0 ? `${int(sim.extra)} answers went wrong that the old version had right.` : `${int(-sim.extra)} fewer wrong answers. It went well this time, but nothing would have caught it if not.`}`
      : c.state === 'rolled_back' ? `Taken back after ${int(c.seen)} requests, for being worse at ${c.fired.map((f) => (f === 'overall' ? 'the job overall' : nice(f).toLowerCase())).join(' and ')}. ${d > 0 ? `${int(Math.max(0, sim.extra))} extra wrong answer${sim.extra === 1 ? '' : 's'}, not about ${int(d)}.` : 'It is better on average, but that average hid a loss.'}`
      : `Every stage passed, so everyone gets it. ${sim.extra < 0 ? `${int(-sim.extra)} fewer wrong answers on the way.` : `It cost ${int(sim.extra)} extra wrong answers on the way.`}`);
    if (state.own) put($('#ownSay'), $('#say').textContent);
  }

  // ---- the buttons ----
  const SHIPS = [['Release a worse model', 'gemini-1.5-flash-002', {}], ['Release a better one', 'gemini-1.5-pro-002', {}], ['Better, with one flaw', 'mistral-large-2407', {}], ['Give the worse one to everyone', 'gemini-1.5-flash-002', { all: true }]];
  $('#ships').innerHTML = SHIPS.map(([t, , o], i) => `<button type="button" class="fx-act ${o.all ? 'hot' : ''}" data-ship="${i}">${t}</button>`).join('');
  const go = (i, more = {}) => { $('#pair').value = i; state.seed += 1; start({ pair: pairs[i], own: false, ...more }); };
  $('#ships').onclick = (e) => { const b = e.target.closest('[data-ship]'); if (b) { const [, c, o] = SHIPS[b.dataset.ship]; const i = find(c); go(i < 0 ? 0 : i, { guard: true, tol: 0.02, ...o }); } };
  select($('#pair'), pairs.map((p, i) => [i, `${NAME(p.base)} to ${NAME(p.candidate)}`]), find('gemini-1.5-flash-002'), (i) => { if (sim) go(+i); });
  seg($('#guards'), [['1', 'Every task'], ['0', 'Overall only']], '1', (v) => { state.guard = v === '1'; if (sim) start(); });
  seg($('#tol'), [['0', 'None'], ['0.01', '1 pt'], ['0.02', '2 pts'], ['0.05', '5 pts']], '0.02', (v) => { state.tol = +v; if (sim) start(); });
  $('#again').onclick = () => { state.seed += 1; start(); };
  $('#pause').onclick = () => { if (sim.c.state !== 'running') return; state.paused = !state.paused; put($('#pause'), state.paused ? 'Carry on' : 'Pause'); $('#pause').setAttribute('aria-pressed', state.paused); };
  $('#speed').onchange = (e) => { state.speed = +e.target.value; };

  // ---- your own upgrade: move each task's score, keeping the old version's record ----
  const base = pairs[find('gemini-1.5-pro-002')], own = Object.fromEntries(base.tasks.map((t) => [t.task, 0]));
  own.math = -8; own.mmlu = 3;
  const made = () => ({ base: base.base, candidate: 'your-upgrade', tasks: base.tasks.map((t) => { const n = size(t), right = t.both + t.broke, want = Math.max(0, Math.min(n, right + (own[t.task] / 100) * n)), churn = Math.min(0.02 * n, right, n - want, want, n - right), now = Math.max(0, want - right) + churn, lost = Math.max(0, right - want) + churn; return { task: t.task, both: right - lost, broke: lost, fixed: now, neither: n - right - now }; }) });
  $('#sliders').innerHTML = base.tasks.map((t) => `<label><span>${esc(nice(t.task))}<small>old version: ${pct((t.both + t.broke) / size(t), 0)} right</small></span><input type="range" min="-20" max="10" step="1" value="${own[t.task]}" data-t="${t.task}"><output></output></label>`).join('');
  const showOwn = () => { document.querySelectorAll('#sliders input').forEach((i) => { const v = +i.value; own[i.dataset.t] = v; const o = i.nextElementSibling; o.textContent = v ? `${Math.abs(v)} points ${v > 0 ? 'better' : 'worse'}` : 'no change'; o.className = v > 0 ? 'ok' : v < 0 ? 'no' : ''; }); };
  $('#sliders').oninput = showOwn;
  $('#flat').onclick = () => { document.querySelectorAll('#sliders input').forEach((i) => { i.value = 0; }); showOwn(); };
  $('#release').onclick = () => { const p = made(); state.seed += 1; put($('#ownSay'), 'Released. The result appears here in a few seconds, and on the chart above.'); start({ pair: p, own: true }); };
  showOwn();

  // ---- who gets it ----
  const flag = { name: FLAG, enabled: true, rules: [{ if: { plan: 'enterprise' }, serve: 'control' }] };
  function whoIs() {
    const id = $('#uid').value.trim() || 'anonymous', b = bucket(FLAG, id), at = [...STAGES, 100], plan = $('#plan').value;
    $('#ruler').innerHTML = `${at.map((p, i) => { const a = i ? at[i - 1] : 0; return `<i style="left:${Math.sqrt(a) * 10}%;width:${(Math.sqrt(p) - Math.sqrt(a)) * 10}%"><span>${p}%</span></i>`; }).join('')}<b style="left:${Math.sqrt(b / 100) * 10}%"></b>`;
    $('#when').innerHTML = at.map((p) => { const [v, why] = evaluate(flag, id, { plan }, p); return `<li class="${v === 'candidate' ? 'new' : ''}"><span>At ${p}%</span><b>${v === 'candidate' ? 'new version' : 'old version'}</b><small>${why.startsWith('rule') ? 'enterprise rule' : why === 'flag off' ? 'switched off' : ''}</small></li>`; }).join('');
    const first = at.find((p) => b < p * 100);
    $('#whoSay').innerHTML = `<code>${esc(id)}</code> lands in bucket ${int(b)} of ${int(BUCKETS)}. ${!flag.enabled ? 'The kill switch is on, so everyone gets the old version.' : plan === 'enterprise' ? 'A rule keeps enterprise customers on the old version, whatever the bucket.' : `They join when the release reaches ${first}%, and stay in from then on.`}`;
  }
  $('#uid').oninput = whoIs;
  $('#plan').onchange = whoIs;
  $('#kill').onclick = () => { flag.enabled = !flag.enabled; $('#kill').setAttribute('aria-pressed', !flag.enabled); whoIs(); };
  live.who = (i) => { $('#uid').value = `u${i}`; whoIs(); $('#who').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
  whoIs();

  // ---- a hundred identical releases ----
  const rec = Object.fromEntries(summary.identical.map((r) => [`${r.method}/${r.guardrails}`, r])), aa = pairs[0].tasks.map((t) => ({ task: t.task, both: t.both + t.broke, broke: 0, fixed: 0, neither: t.fixed + t.neither }));
  const rate = (k) => pct(rec[k].false_rollbacks / rec[k].runs);
  const blank = () => { for (const id of ['#dotsN', '#dotsV']) $(id).innerHTML = '<i></i>'.repeat(100); put($('#sayN'), `Recorded over 1,200 releases: ${rate('naive/overall')} false alarms.`); put($('#sayV'), `Recorded over 1,200 releases: ${rate('always_valid/overall')} false alarms, under its 5% promise.`); };
  blank();
  $('#runAA').onclick = async () => {
    const btn = $('#runAA');
    btn.disabled = true;
    blank();
    const hit = { naive: 0, always_valid: 0 }, base0 = Math.floor(Math.random() * 1e9);
    for (let k = 0; k < 100; k++) {
      const two = ['naive', 'always_valid'].map((method) => new Canary({ stages: STAGES, stage_requests: PER, tolerance: 0, method })), next = traffic(aa, buckets, base0 + k);
      for (let i = 0; i < HORIZON && two.some((c) => c.state === 'running'); i++) { const q = next(); for (const c of two) if (c.state === 'running') c.record(q.bucket < c.percent * 100 ? 1 : 0, q.old, null); }
      two.forEach((c, j) => { const bad = c.state === 'rolled_back'; if (bad) hit[c.method]++; $(j ? '#dotsV' : '#dotsN').children[k].className = bad ? 'no' : 'ok'; });
      if (k % 2) { put($('#sayN'), `${hit.naive} false alarms in ${k + 1}`); put($('#sayV'), `${hit.always_valid} false alarm${hit.always_valid === 1 ? '' : 's'} in ${k + 1}`); await new Promise((r) => { setTimeout(r); }); }
    }
    put($('#sayN'), `${hit.naive} false alarms in 100 here. Recorded over 1,200: ${rate('naive/overall')}.`);
    put($('#sayV'), `${hit.always_valid} false alarm${hit.always_valid === 1 ? '' : 's'} in 100 here. Recorded over 1,200: ${rate('always_valid/overall')}.`);
    btn.disabled = false;
  };

  // ---- the recorded bench ----
  const ups = summary.upgrades.filter((u) => u.guardrails === 'segments').sort((a, b) => b.direct_switch_extra_wrong - a.direct_switch_extra_wrong), most = Math.max(...ups.map((u) => Math.abs(u.direct_switch_extra_wrong)));
  $('#bars6').innerHTML = `<div class="six">${ups.map((u) => { const row = (v, cls) => `<div class="tr"><i class="${cls} ${v < 0 ? 'less' : ''}" style="width:${Math.max(0.6, (40 * Math.abs(v)) / most)}%"></i><span style="${v < 0 ? 'right' : 'left'}:calc(50% + ${(40 * Math.abs(v)) / most}% + 8px)">${int(v)}</span></div>`; return `<div class="up"><div><b>${esc(NAME(u.candidate))}</b><small>${u.rolled_back} of ${u.runs} taken back${u.fired.length && u.rolled_back > 5 ? `, for ${u.fired.filter((f) => f !== 'overall').map((f) => nice(f).toLowerCase()).join(', ')}` : ''}</small></div><div>${row(Math.round(u.direct_switch_extra_wrong), 'all')}${row(Math.round(u.median_extra_wrong), 'flag')}</div></div>`; }).join('')}</div>`;
  const key = document.createElement('div');
  $('#bars6').append(key);
  legend(key, [{ name: 'Everyone at once', color: 'var(--bad)' }, { name: 'Behind the flag', color: 'var(--accent)' }]);
  key.insertAdjacentHTML('beforeend', '<p class="small muted">Left of the middle means fewer wrong answers than before.</p>');
  table($('#table'), [
    { key: 'name', label: 'Upgrade' }, { key: 'guard', label: 'Guarding' }, { key: 'rb', label: 'Taken back', num: true }, { key: 'when', label: 'Median request', num: true }, { key: 'served', label: 'Answers by the new version', num: true }, { key: 'extra', label: 'Extra wrong', num: true }, { key: 'direct', label: 'Everyone at once', num: true },
  ], summary.upgrades.map((u) => ({ name: `${NAME(u.base)} to ${NAME(u.candidate)}`, guard: u.guardrails === 'segments' ? 'every task' : 'overall', rb: `${u.rolled_back}/${u.runs}`, when: u.median_rollback_request ? int(u.median_rollback_request) : '–', served: int(u.median_served), extra: int(u.median_extra_wrong), direct: int(u.direct_switch_extra_wrong) })), { label: 'All twelve results' });

  start();
} catch (err) {
  fail(err);
}
