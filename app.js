'use strict';

/* =========================================================================
   Wolf · golf betting game scorekeeper
   Plain JS, no dependencies. All data lives in this device's localStorage.
   ========================================================================= */

const STORE_KEY = 'wolf-golf-v1';
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 5;

const DEFAULT_SETTINGS = {
  points: {
    teamWin: 2,   // wolf + partner win: each gets
    oppWin: 3,    // opponents beat wolf + partner: each gets
    loneWin: 4,   // lone wolf wins: wolf gets
    loneLoss: 1,  // lone wolf loses: each opponent gets
    blindWin: 6,  // blind wolf wins: wolf gets
    blindLoss: 2, // blind wolf loses: each opponent gets
  },
  dollarsPerPoint: 1,
  allowance: 100,         // % of course handicap
  playOffLow: true,       // strokes relative to the lowest handicap
  useNet: true,           // decide holes on net (true) or gross (false)
  carryover: false,       // tied holes carry points to the next hole
  lastHolesRule: 'lowest',// leftover holes: 'lowest' = last-place player is wolf, 'rotate'
  wolfTees: 'first',      // wolf hits 'first' or 'last'
};
// Shared data lives in a private GitHub repo (see its .github/workflows/save-data.yml).
// Shared data lives as CSV files in this GitHub repo (see .github/workflows/save-data.yml).
// Public app code lives in APP_REPO; group data (CSV log, live rounds) in the private DATA_REPO.
const APP_REPO = 'nharris-HEC/wolf_app';
const DATA_REPO = 'nharris-HEC/wolf_data';

// The regular group. Used to seed the directory if the shared list can't be loaded.
const KNOWN_PLAYERS = [
  'Aidan Gray', 'Peter Gebert', 'Nick Harris', 'Nick Smith', 'Connor Sesnon', 'Jory Simpson',
  'Nate Harris', 'Keaton Gray', 'Preston White', 'Carson Corbaley', 'Ryan Benjamin',
];

// Generic par-72 template used when adding a course (edit to match the real card).
const TEMPLATE_PARS = [4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 3, 4, 5, 4, 4, 3, 4, 5];
const TEMPLATE_SI = [7, 11, 15, 1, 3, 13, 17, 9, 5, 8, 12, 16, 2, 4, 14, 18, 10, 6];

/* ---------------- utilities ---------------- */
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
const fmtIdx = (v) => (v === '' || v == null ? '—' : v < 0 ? '+' + Math.abs(v) : String(v));
const slugify = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const localDate = (d = new Date()) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
const fmtMoney = (v) => {
  const a = Math.abs(Math.round(v * 100) / 100);
  const s = Number.isInteger(a) ? String(a) : a.toFixed(2);
  return (v > 0.004 ? '+' : v < -0.004 ? '−' : '') + '$' + s;
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ic = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const wolfIc = (cls = '') => `<img class="wolf-ic ${cls}" src="img/wolf.png" alt="">`;
const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
function setPath(o, p, v) {
  const ks = p.split('.');
  let x = o;
  for (let i = 0; i < ks.length - 1; i++) x = x[ks[i]];
  x[ks[ks.length - 1]] = v;
}
function withDefaults(s) {
  s = s || {};
  return { ...clone(DEFAULT_SETTINGS), ...s, points: { ...DEFAULT_SETTINGS.points, ...(s.points || {}) } };
}

/* ---------------- state ---------------- */
function loadState() {
  const base = {
    courses: [], roster: [], round: null, history: [], lastSettings: null,
    sync: { token: '', repo: '', pending: [], lastError: '' },
    shared: { results: [], pulledAt: null },
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    return saved ? { ...base, ...saved } : base;
  } catch {
    return base;
  }
}
let state = loadState();
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { alert('Could not save to this device: ' + e.message); }
}

const app = document.getElementById('app');
const tabs = document.getElementById('tabs');
const ui = { view: 'home', arg: null, draft: null, courseEdit: null, returnTo: null };

const getCourse = (id) => state.courses.find((c) => c.id === id);
const parTotal = (holes) => holes.reduce((a, h) => a + num(h.par), 0);

/* =========================================================================
   Handicaps & scoring engine
   ========================================================================= */

function courseHandicap(index, tee, coursePar) {
  return Math.round(num(index) * (num(tee.slope, 113) / 113) + (num(tee.rating, coursePar) - coursePar));
}

function handicaps(r) {
  // Some tees (e.g. women's) have their own par; fall back to the scorecard par.
  const coursePar = num(r.course.tee.par) || parTotal(r.course.holes);
  const n = r.holeIdxs.length;
  const list = r.players.map((p) => {
    const ch = courseHandicap(p.index, r.course.tee, coursePar);
    return { id: p.id, ch, ph: Math.round(ch * (num(r.settings.allowance, 100) / 100) * (n / 18)) };
  });
  const low = Math.min(...list.map((x) => x.ph));
  const out = {};
  list.forEach((x) => { out[x.id] = { ch: x.ch, ph: x.ph, strokes: r.settings.playOffLow ? x.ph - low : x.ph }; });
  return out;
}

// strokes[pid][holeIdx]: handicap strokes on each hole, allocated by stroke index
// among the holes actually being played (so 9-hole rounds allocate correctly).
function strokeMap(r, hc) {
  const sorted = [...r.holeIdxs].sort((a, b) => num(r.course.holes[a].si, 99) - num(r.course.holes[b].si, 99));
  const n = sorted.length;
  const map = {};
  r.players.forEach((p) => {
    const s = hc[p.id].strokes;
    const m = {};
    sorted.forEach((h, rank) => {
      if (s >= 0) m[h] = Math.floor(s / n) + (rank < s % n ? 1 : 0);
      else { const a = -s; m[h] = -(Math.floor(a / n) + (rank >= n - (a % n) ? 1 : 0)); }
    });
    map[p.id] = m;
  });
  return map;
}

function teeOrder(ids, wolf, mode) {
  const i = ids.indexOf(wolf);
  const rot = [...ids.slice(i), ...ids.slice(0, i)];
  return mode === 'last' ? [...rot.slice(1), rot[0]] : rot;
}

function computeRound(r) {
  const S = withDefaults(r.settings);
  const P = S.points;
  const hc = handicaps(r);
  const sm = strokeMap(r, hc);
  const ids = r.order;
  const N = ids.length;
  const n = r.holeIdxs.length;
  const rotationHoles = Math.floor(n / N) * N;
  const totals = Object.fromEntries(ids.map((id) => [id, 0]));
  const gross = Object.fromEntries(ids.map((id) => [id, 0]));
  const net = Object.fromEntries(ids.map((id) => [id, 0]));
  const thru = Object.fromEntries(ids.map((id) => [id, 0]));
  const wolfRec = Object.fromEntries(ids.map((id) => [id, { w: 0, l: 0, t: 0, lone: 0 }]));
  let carry = 0;
  const holes = [];

  r.holeIdxs.forEach((hi, k) => {
    const hd = r.holes[hi] || {};
    const courseHole = r.course.holes[hi];
    let wolf;
    let wolfWhy = 'rotation';
    if (hd.wolfOverride && ids.includes(hd.wolfOverride)) { wolf = hd.wolfOverride; wolfWhy = 'manual'; }
    else if (k >= rotationHoles && S.lastHolesRule === 'lowest') {
      const low = Math.min(...ids.map((id) => totals[id]));
      wolf = ids.find((id) => totals[id] === low);
      wolfWhy = 'last place';
    } else wolf = ids[k % N];

    let dec = hd.decision || null;
    if (dec && dec.type === 'partner' && (dec.partner === wolf || !ids.includes(dec.partner))) dec = null;

    const scores = hd.scores || {};
    const strokes = {};
    const nets = {};
    let allIn = true;
    ids.forEach((id) => {
      strokes[id] = sm[id][hi];
      const g = scores[id];
      if (g == null) { allIn = false; nets[id] = null; }
      else {
        nets[id] = g - strokes[id];
        gross[id] += g; net[id] += nets[id]; thru[id] += 1;
      }
    });

    const h = {
      hi, k, num: hi + 1, par: num(courseHole.par), si: courseHole.si,
      yards: courseHole.yards && r.course.tee.yardKey ? courseHole.yards[r.course.tee.yardKey] || null : null,
      wolf, wolfWhy, tee: teeOrder(ids, wolf, S.wolfTees),
      decision: dec, gross: scores, net: nets, strokes,
      complete: !!dec && allIn, result: null, pts: {}, mult: S.carryover ? 1 + carry : 1,
      wolfTeam: dec ? (dec.type === 'partner' ? [wolf, dec.partner] : [wolf]) : null,
    };

    if (h.complete) {
      const cmp = (id) => (S.useNet ? nets[id] : scores[id]);
      h.opp = ids.filter((id) => !h.wolfTeam.includes(id));
      h.wolfBest = Math.min(...h.wolfTeam.map(cmp));
      h.oppBest = Math.min(...h.opp.map(cmp));
      const rec = wolfRec[wolf];
      if (dec.type !== 'partner') rec.lone += 1;
      if (h.wolfBest < h.oppBest) {
        h.result = 'wolf';
        const v = dec.type === 'partner' ? P.teamWin : dec.type === 'lone' ? P.loneWin : P.blindWin;
        h.wolfTeam.forEach((id) => { h.pts[id] = num(v) * h.mult; });
        rec.w += 1; carry = 0;
      } else if (h.oppBest < h.wolfBest) {
        h.result = 'opp';
        const v = dec.type === 'partner' ? P.oppWin : dec.type === 'lone' ? P.loneLoss : P.blindLoss;
        h.opp.forEach((id) => { h.pts[id] = num(v) * h.mult; });
        rec.l += 1; carry = 0;
      } else {
        h.result = 'tie';
        rec.t += 1;
        if (S.carryover) carry += 1;
      }
      Object.entries(h.pts).forEach(([id, v]) => { totals[id] += v; });
    }
    h.carryAfter = carry;
    holes.push(h);
  });

  // Settle-up: everyone settles the point difference with everyone else.
  const sum = ids.reduce((a, id) => a + totals[id], 0);
  const dpp = num(S.dollarsPerPoint);
  const money = Object.fromEntries(ids.map((id) => [id, (N * totals[id] - sum) * dpp]));

  return { S, hc, holes, totals, money, gross, net, thru, wolfRec, payments: settleUp(money) };
}

function settleUp(money) {
  const debt = Object.entries(money).filter(([, v]) => v < -0.004).map(([id, v]) => ({ id, v: -v }));
  const cred = Object.entries(money).filter(([, v]) => v > 0.004).map(([id, v]) => ({ id, v }));
  debt.sort((a, b) => b.v - a.v); cred.sort((a, b) => b.v - a.v);
  const out = [];
  let i = 0, j = 0;
  while (i < debt.length && j < cred.length) {
    const amt = Math.min(debt[i].v, cred[j].v);
    out.push({ from: debt[i].id, to: cred[j].id, amt });
    debt[i].v -= amt; cred[j].v -= amt;
    if (debt[i].v < 0.005) i++;
    if (cred[j].v < 0.005) j++;
  }
  return out;
}

/* =========================================================================
   Routing & rendering
   ========================================================================= */

// Route right away (not on the later hashchange) so a render in between can't
// bounce back to the old view.
function go(h) {
  if (location.hash === '#' + h) route();
  else { location.hash = h; route(); }
}
function route() {
  const [view, arg] = (location.hash.slice(1) || 'home').split('/');
  const changed = view !== ui.view || arg !== ui.arg;
  ui.view = view; ui.arg = arg;
  render();
  if (changed) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => {
  const [view, arg] = (location.hash.slice(1) || 'home').split('/');
  if (view !== ui.view || arg !== ui.arg) route();
});

const ROUND_VIEWS = ['play', 'card', 'board', 'menu'];

function render() {
  if (ROUND_VIEWS.includes(ui.view) && !state.round) { go('home'); return; }
  const views = {
    home: renderHome, setup: renderSetup, play: renderPlay, card: renderCardView,
    board: renderBoardView, menu: renderMenu, courses: renderCourses, course: renderCourseEdit, find: renderFind,
    players: renderRoster, history: renderHistory, hist: renderHistoryDetail, rules: renderRules, sync: renderSync,
  };
  app.innerHTML = (views[ui.view] || renderHome)();
  if (ui.flash) { app.insertAdjacentHTML('afterbegin', `<div class="notice">${esc(ui.flash)}</div>`); ui.flash = null; }
  renderTabs();
  if (ui.view === 'play') {
    const cur = app.querySelector('.strip .cur');
    if (cur) cur.parentElement.scrollLeft = cur.offsetLeft - cur.parentElement.clientWidth / 2;
  }
  if (ui.view === 'course') markDupSI();
}

function renderTabs() {
  const show = ROUND_VIEWS.includes(ui.view) && state.round;
  tabs.hidden = !show;
  document.body.classList.toggle('has-tabs', !!show);
  if (!show) return;
  const t = [['play', 'flag', 'Hole'], ['card', 'card', 'Card'], ['board', 'trophy', 'Standings'], ['menu', 'sliders', 'Round']];
  tabs.innerHTML = t.map(([v, i, l]) => `<a href="#${v}" class="${ui.view === v ? 'on' : ''}">${ic(i)}${l}</a>`).join('');
}

const backBar = (title, to = 'home', extra = '') =>
  `<div class="bar"><a class="btn icon" href="#${to}" aria-label="Back">${ic('left')}</a><h2>${esc(title)}</h2>${extra}</div>`;

/* ---------------- home ---------------- */
function renderHome() {
  const r = state.round;
  let resume = '';
  if (r) {
    const C = computeRound(r);
    const done = C.holes.filter((h) => h.complete).length;
    resume = `<div class="card resume">
      <div class="eyebrow">Round in progress</div>
      <h3 style="margin-top:4px">${esc(r.course.name)} <small>· ${esc(r.course.tee.name)}</small></h3>
      <p class="hint">${r.players.map((p) => esc(p.name)).join(', ')} · ${done}/${r.holeIdxs.length} holes</p>
      <button class="btn primary big block" data-action="go" data-to="play" style="margin:10px 0 0">${ic('flag')} Resume round</button>
    </div>`;
  }
  return `
    <header class="hero">
      <img class="emblem" src="img/wolf.png" alt="Wolf logo">
      <h1>WOLF</h1>
      <p>Golf betting game</p>
    </header>
    ${resume}
    ${liveListCard()}
    <button class="btn ${r ? '' : 'primary'} big block" data-action="new-round">${ic('plus')} New round</button>
    <div class="grid2">
      <a class="btn tile" href="#courses">${ic('pin')}Courses</a>
      <a class="btn tile" href="#players">${ic('users')}Players</a>
      <a class="btn tile" href="#history">${ic('clock')}History</a>
      <a class="btn tile" href="#rules">${ic('book')}How to play</a>
    </div>
    <p class="hint" style="text-align:center;margin-top:18px">${syncStatusLine()}</p>
    <p class="hint" style="text-align:center">Tip: “Add to Home Screen” to use it like an app.</p>`;
}

/* ---------------- setup ---------------- */
function newDraft() {
  const c = state.courses[0];
  return {
    courseId: c ? c.id : '',
    teeIdx: 0,
    holesMode: '18',
    players: [],
    settings: withDefaults(state.lastSettings),
    error: '',
  };
}

function draftCH(p) {
  const d = ui.draft;
  const c = getCourse(d.courseId);
  if (!c || !c.tees[d.teeIdx]) return '';
  const tee = c.tees[d.teeIdx];
  const ch = courseHandicap(p.index, tee, num(tee.par) || parTotal(c.holes));
  return `Course handicap ${fmtIdx(ch)}`;
}

function renderSetup() {
  if (!ui.draft) ui.draft = newDraft();
  const d = ui.draft;
  const c = getCourse(d.courseId);

  const coursePart = state.courses.length === 0
    ? `<p class="hint">No courses saved yet.</p>
       <button class="btn primary block" data-action="find-course" data-return="setup">${ic('locate')} Find a course near me</button>
       <button class="btn block" data-action="new-course" data-return="setup">${ic('edit')} Enter a scorecard by hand</button>`
    : `<label class="f"><span>Course</span><select data-draft="courseId">
        ${state.courses.map((x) => `<option value="${x.id}" ${x.id === d.courseId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
       </select></label>
       ${c ? `<label class="f"><span>Tees</span><select data-draft="teeIdx">
         ${c.tees.map((t, i) => `<option value="${i}" ${i === d.teeIdx ? 'selected' : ''}>${esc(t.name)} · ${t.rating}/${t.slope}</option>`).join('')}
       </select></label>` : ''}
       <div class="seg" style="margin-bottom:10px">
         ${[['18', '18 holes'], ['front', 'Front 9'], ['back', 'Back 9']].map(([v, l]) =>
           `<button data-action="holes-mode" data-v="${v}" class="${d.holesMode === v ? 'sel' : ''}">${l}</button>`).join('')}
       </div>
       <div class="row wrap">
         <button class="btn sm" data-action="find-course" data-return="setup">${ic('locate')} Find nearby</button>
         <button class="btn sm" data-action="new-course" data-return="setup">${ic('plus')} Add by hand</button>
       </div>`;

  const inDraft = new Set(d.players.map((p) => p.id));
  const rosterChips = state.roster.filter((p) => !inDraft.has(p.id));

  const players = d.players.map((p, i) => `
    <div class="prow">
      <span class="num">${i + 1}</span>
      <input type="text" placeholder="Name" value="${esc(p.name)}" data-dp="${i}:name" autocomplete="off" autocapitalize="words">
      <input type="number" inputmode="decimal" step="0.1" placeholder="Index" value="${esc(p.index)}" data-dp="${i}:index" aria-label="Handicap index">
      <div class="ctrl">
        <button class="btn" data-action="move-player" data-i="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${ic('up')}</button>
        <button class="btn" data-action="remove-player" data-i="${i}" aria-label="Remove">${ic('x')}</button>
      </div>
      <div class="ch" data-ch="${i}">${draftCH(p)}</div>
    </div>`).join('');

  return `
    ${backBar('New round')}
    <section class="card"><h3>Course</h3>${coursePart}</section>
    <section class="card">
      <h3>Players <small>· in wolf order</small></h3>
      ${players || '<p class="hint">Add 3–5 players. Four is the classic game.</p>'}
      ${rosterChips.length ? `<div class="hint">Saved players:</div><div class="chips">
        ${[...rosterChips].sort((a, b) => a.name.localeCompare(b.name)).map((p) => `<button class="chip" data-action="add-roster" data-id="${p.id}">+ ${esc(p.name)} <span class="muted">${fmtIdx(p.index)}</span></button>`).join('')}
      </div>` : ''}
      <div class="row">
        <button class="btn sm" data-action="add-player" ${d.players.length >= MAX_PLAYERS ? 'disabled' : ''}>${ic('plus')} New player</button>
        <button class="btn sm" data-action="shuffle" ${d.players.length < 2 ? 'disabled' : ''}>${ic('shuffle')} Random order</button>
      </div>
      <p class="hint">Player 1 is the wolf on hole 1. Enter handicap <b>index</b>; use a negative number for a plus handicap.</p>
    </section>
    <section class="card"><details><summary>Game settings</summary>${settingsForm(d.settings, 'draft')}</details></section>
    ${d.error ? `<p class="err">${esc(d.error)}</p>` : ''}
    <button class="btn primary big block" data-action="start-round">${wolfIc()} Tee it up</button>`;
}

function settingsForm(s, scope) {
  const field = (label, path, step = 1) =>
    `<label class="f"><span>${label}</span><input type="number" inputmode="decimal" step="${step}" value="${esc(getPath(s, path))}" data-set="${path}" data-scope="${scope}"></label>`;
  const toggle = (label, path) =>
    `<label class="toggle"><input type="checkbox" ${getPath(s, path) ? 'checked' : ''} data-set="${path}" data-scope="${scope}"> ${label}</label>`;
  const select = (label, path, opts) =>
    `<label class="f full"><span>${label}</span><select data-set="${path}" data-scope="${scope}">
      ${opts.map(([v, l]) => `<option value="${v}" ${getPath(s, path) === v ? 'selected' : ''}>${l}</option>`).join('')}
    </select></label>`;
  return `<div class="form-grid">
    <h4>Points (each player on the winning side)</h4>
    ${field('Wolf + partner win', 'points.teamWin')}
    ${field('Others beat wolf team', 'points.oppWin')}
    ${field('Lone wolf wins', 'points.loneWin')}
    ${field('Lone wolf loses', 'points.loneLoss')}
    ${field('Blind wolf wins', 'points.blindWin')}
    ${field('Blind wolf loses', 'points.blindLoss')}
    <h4>Money</h4>
    ${field('$ per point', 'dollarsPerPoint', 0.25)}
    <div></div>
    <h4>Handicaps</h4>
    ${field('Allowance %', 'allowance', 5)}
    <div></div>
    ${toggle('Play off the low handicap', 'playOffLow')}
    ${toggle('Decide holes on net scores', 'useNet')}
    <h4>Rules</h4>
    ${toggle('Tied holes carry over (next hole worth more)', 'carryover')}
    ${select('Leftover holes (e.g. 17 & 18 with four players)', 'lastHolesRule', [['lowest', 'Player in last place is the wolf'], ['rotate', 'Keep rotating']])}
    ${select('Wolf tees off', 'wolfTees', [['first', 'First'], ['last', 'Last']])}
  </div>`;
}

function startRound() {
  const d = ui.draft;
  const c = getCourse(d.courseId);
  const names = d.players.map((p) => p.name.trim());
  d.error = '';
  if (!c) d.error = 'Pick or add a course first.';
  else if (d.players.length < MIN_PLAYERS) d.error = `Wolf needs at least ${MIN_PLAYERS} players.`;
  else if (names.some((n) => !n)) d.error = 'Every player needs a name.';
  else if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) d.error = 'Player names must be different.';
  if (d.error) { render(); return; }

  if (state.round && !confirm('Replace the round in progress? It will be discarded.')) return;

  // A blank index plays as scratch but stays blank, so it doesn't overwrite the shared directory.
  const players = d.players.map((p) => ({ id: p.id, name: p.name.trim(), index: p.index === '' || p.index == null ? '' : num(p.index) }));
  const holeIdxs = d.holesMode === 'front' ? [...Array(9).keys()]
    : d.holesMode === 'back' ? [...Array(9).keys()].map((i) => i + 9)
    : [...Array(18).keys()];

  // remember players for next time (new players get a readable id like "nick-harris")
  players.forEach((p) => {
    const ex = state.roster.find((x) => x.id === p.id) || state.roster.find((x) => x.name.toLowerCase() === p.name.toLowerCase());
    if (ex) {
      if (ex.index !== p.index || ex.name !== p.name) ex.dirty = true;
      ex.name = p.name; ex.index = p.index; p.id = ex.id;
    } else {
      p.id = uniquePlayerId(p.name);
      state.roster.push({ ...p, dirty: true });
    }
  });

  state.round = {
    id: uid(),
    date: new Date().toISOString(),
    course: { id: c.id, name: c.name, tee: clone(c.tees[d.teeIdx]), holes: clone(c.holes) },
    holeIdxs,
    players,
    order: players.map((p) => p.id),
    settings: clone(d.settings),
    holes: {},
    current: 0,
  };
  state.lastSettings = clone(d.settings);
  ui.draft = null;
  save();
  startLive(state.round); // share it live if this phone is unlocked
  go('play');
}

/* ---------------- play (one hole) ---------------- */
function pname(r, id) { const p = r.players.find((x) => x.id === id); return p ? p.name : '?'; }

function scoreClass(g, par) {
  if (g == null) return '';
  const d = g - par;
  return d <= -2 ? 's-eagle' : d === -1 ? 's-birdie' : d === 1 ? 's-bogey' : d >= 2 ? 's-double' : '';
}

function renderPlay() {
  const r = state.round;
  const C = computeRound(r);
  const n = r.holeIdxs.length;
  r.current = Math.max(0, Math.min(n - 1, r.current || 0));
  const h = C.holes[r.current];
  const S = C.S;
  const P = S.points;
  const name = (id) => esc(pname(r, id));
  const dec = h.decision;

  const strip = C.holes.map((x, k) =>
    `<button data-action="goto" data-k="${k}" class="${k === r.current ? 'cur' : x.complete ? 'done' : ''}">${x.num}</button>`).join('');

  const whyTag = h.wolfWhy === 'last place' ? '<span class="tag">last place</span>' : h.wolfWhy === 'manual' ? '<span class="tag">set manually</span>' : '';
  const partners = h.tee.filter((id) => id !== h.wolf);
  const multTxt = h.mult > 1 ? ` ×${h.mult}` : '';

  const decideBtns = `
    <div class="lbl">Wolf's call${h.mult > 1 ? ` · <span style="color:var(--navy-700)">${h.mult}× carryover</span>` : ''}</div>
    <div class="btn-row">
      ${partners.map((id) => `<button class="btn ${dec && dec.type === 'partner' && dec.partner === id ? 'sel' : ''}" data-action="decide" data-type="partner" data-pid="${id}">${ic('users')} ${name(id)}</button>`).join('')}
    </div>
    <div class="btn-row">
      <button class="btn ${dec && dec.type === 'lone' ? 'sel' : ''}" data-action="decide" data-type="lone">${wolfIc()} Lone Wolf <small>${P.loneWin}${multTxt}</small></button>
      <button class="btn ${dec && dec.type === 'blind' ? 'sel' : ''}" data-action="decide" data-type="blind">${ic('eye-off')} Blind Wolf <small>${P.blindWin}${multTxt}</small></button>
    </div>`;

  const rows = h.tee.map((id) => {
    const g = h.gross[id];
    const st = h.strokes[id];
    const dots = st > 0 ? '•'.repeat(st) : st < 0 ? `+${-st}` : '';
    let team = '', label = '';
    if (h.wolfTeam) {
      if (h.wolfTeam.includes(id)) { team = 't-wolf'; label = id === h.wolf ? 'Wolf' : 'Partner'; }
      else { team = 't-opp'; label = 'Opponent'; }
    } else if (id === h.wolf) { team = 't-wolf'; label = 'Wolf'; }
    const netTxt = g == null ? '' : S.useNet && st !== 0 ? ` · net ${h.net[id]}` : '';
    const ptsTxt = h.pts[id] ? `<span class="win-pill">+${h.pts[id]}</span>` : '';
    return `<div class="srow ${team}">
      <div class="sname"><b>${name(id)}</b><span class="dots" title="handicap strokes">${dots}</span>${ptsTxt}
        <div class="sub"><span class="role">${label || '&nbsp;'}</span>${netTxt}</div></div>
      <div class="stepper">
        <button class="btn" data-action="score" data-pid="${id}" data-d="-1" aria-label="Minus one">${ic('minus')}</button>
        <button class="sval ${g == null ? 'empty' : scoreClass(g, h.par)}" data-action="score" data-pid="${id}" data-d="0" aria-label="Set par">${g == null ? '–' : g}</button>
        <button class="btn" data-action="score" data-pid="${id}" data-d="1" aria-label="Plus one">${ic('plus')}</button>
      </div>
    </div>`;
  }).join('');

  let result;
  if (!dec) result = `<p class="hint">Waiting on the wolf's call.</p>`;
  else if (!h.complete) result = `<p class="hint">Enter everyone's score to settle the hole.</p>`;
  else if (h.result === 'tie') {
    result = `<div class="big">Hole halved (${h.wolfBest} – ${h.oppBest})</div>
      <p class="hint">${S.carryover ? `Points carry: next hole is worth ${h.carryAfter + 1}×.` : 'No points awarded.'}</p>`;
  } else {
    const side = h.result === 'wolf'
      ? (dec.type === 'partner' ? `${name(h.wolf)} & ${name(dec.partner)} win` : `${dec.type === 'blind' ? 'Blind' : 'Lone'} Wolf ${name(h.wolf)} wins`)
      : (dec.type === 'partner' ? 'Opponents win' : `${name(h.wolf)} loses`);
    const award = Object.entries(h.pts).map(([id, v]) => `<span>${name(id)} <b>+${v}</b></span>`).join('');
    result = `<div class="big">${side}</div><p class="hint">${S.useNet ? 'Net' : 'Gross'} best ball ${h.wolfBest} vs ${h.oppBest}</p>
      <div class="mini" style="justify-content:center">${award}</div>`;
  }
  const resultCls = h.result === 'wolf' ? 'win' : h.result === 'opp' ? 'lose' : '';

  const standings = [...r.order].sort((a, b) => C.totals[b] - C.totals[a])
    .map((id) => `<span>${name(id)} <b>${C.totals[id]}</b></span>`).join('');

  const isLast = r.current === n - 1;
  return `
    <div class="hole-head">
      <button class="btn icon" data-action="step" data-d="-1" ${r.current === 0 ? 'disabled' : ''} aria-label="Previous hole">${ic('left')}</button>
      <div class="hole-title">
        <div class="hole-no"><small>Hole</small>${h.num}</div>
        <div class="badges">
          <span class="badge">Par ${h.par}</span>
          ${h.yards ? `<span class="badge">${h.yards} yds</span>` : ''}
          <span class="badge">SI ${esc(h.si)}</span>
        </div>
      </div>
      <button class="btn icon" data-action="step" data-d="1" ${isLast ? 'disabled' : ''} aria-label="Next hole">${ic('right')}</button>
    </div>
    ${liveBadge(r)}
    <div class="strip">${strip}</div>

    <section class="card">
      <div class="wolf-line">${wolfIc()}<span><b>${name(h.wolf)}</b> is the Wolf</span> ${whyTag}</div>
      <div class="tee-order">Tee order: ${h.tee.map(name).join(' → ')}</div>
      ${decideBtns}
    </section>

    <section class="card">${rows}<p class="hint" style="margin:4px 0 0">• = handicap stroke on this hole. Tap a score box to set par.</p></section>

    <section class="card result ${resultCls}">${result}</section>

    <section class="card"><div class="lbl" style="margin-top:0">Points</div><div class="mini">${standings}</div></section>

    <details class="card">
      <summary>Hole options</summary>
      <label class="f" style="margin-top:10px"><span>Who is the wolf on this hole?</span>
        <select data-wolf-override="${h.hi}">
          <option value="">Automatic</option>
          ${r.order.map((id) => `<option value="${id}" ${r.holes[h.hi] && r.holes[h.hi].wolfOverride === id ? 'selected' : ''}>${name(id)}</option>`).join('')}
        </select></label>
      <button class="btn danger sm" data-action="clear-hole">Clear this hole</button>
    </details>

    <div class="nav-row">
      <button class="btn" data-action="step" data-d="-1" ${r.current === 0 ? 'disabled' : ''}>${ic('left')} Prev</button>
      ${isLast ? `<a class="btn primary" href="#board">${ic('trophy')} Final standings</a>`
        : `<button class="btn primary" data-action="step" data-d="1">Next hole ${ic('right')}</button>`}
    </div>`;
}

/* ---------------- scorecard ---------------- */
function cardTable(r, C, interactive) {
  const name = (id) => esc(pname(r, id));
  const hs = C.holes;
  const clickAttr = (k) => (interactive ? ` class="hl" data-action="goto-play" data-k="${k}"` : '');
  const head = `<tr class="head"><th>Hole</th>${hs.map((h, k) => `<th${clickAttr(k)}>${h.num}</th>`).join('')}<th>Tot</th></tr>`;
  const parRow = `<tr><td>Par</td>${hs.map((h) => `<td>${h.par}</td>`).join('')}<td class="tot">${hs.reduce((a, h) => a + h.par, 0)}</td></tr>`;
  const siRow = `<tr><td class="muted">SI</td>${hs.map((h) => `<td class="muted">${esc(h.si)}</td>`).join('')}<td></td></tr>`;
  const wolfRow = `<tr><td>Wolf</td>${hs.map((h) => {
    const d = h.decision;
    const mark = d ? (d.type === 'lone' ? '<sup>L</sup>' : d.type === 'blind' ? '<sup>B</sup>' : '') : '';
    return `<td>${esc(pname(r, h.wolf).slice(0, 3))}${mark}</td>`;
  }).join('')}<td></td></tr>`;

  const grossRows = r.order.map((id) => `<tr><td>${name(id)}</td>${hs.map((h, k) => {
    const g = h.gross[id];
    const team = h.wolfTeam ? (h.wolfTeam.includes(id) ? 'tw' : 'to') : '';
    const st = h.strokes[id];
    const sup = st > 0 ? `<sup>${'•'.repeat(st)}</sup>` : st < 0 ? `<sup>+${-st}</sup>` : '';
    return `<td class="${team} ${interactive ? 'hl' : ''}" ${interactive ? `data-action="goto-play" data-k="${k}"` : ''}><span class="mk ${scoreClass(g, h.par)}">${g == null ? '' : g}</span>${sup}</td>`;
  }).join('')}<td class="tot">${C.thru[id] ? C.gross[id] : ''}</td></tr>`).join('');

  const ptsRows = r.order.map((id) => `<tr><td>${name(id)} <span class="muted">pts</span></td>${hs.map((h) =>
    `<td>${h.pts[id] ? `<span class="pts-pos">${h.pts[id]}</span>` : h.complete ? '<span class="muted">·</span>' : ''}</td>`).join('')}
    <td class="tot">${C.totals[id]}</td></tr>`).join('');

  return `<div class="tbl-wrap"><table class="card-tbl">${head}${parRow}${siRow}${wolfRow}
    <tr class="sep"><td colspan="${hs.length + 2}"></td></tr>${grossRows}
    <tr class="sep"><td colspan="${hs.length + 2}"></td></tr>${ptsRows}</table></div>
    <p class="hint">Blue = wolf's side, grey = opponents. ○ birdie, ◎ eagle, □ bogey, ⧈ double+. • = stroke received. L = lone wolf, B = blind wolf.${interactive ? ' Tap a hole to edit it.' : ''}</p>`;
}

function renderCardView() {
  const r = state.round;
  const C = computeRound(r);
  return `${backBar('Scorecard', 'play')}<section class="card">
    <h3>${esc(r.course.name)} <small>· ${esc(r.course.tee.name)} tees</small></h3>${cardTable(r, C, true)}</section>`;
}

/* ---------------- standings ---------------- */
function boardHtml(r, C) {
  const name = (id) => esc(pname(r, id));
  const ranked = [...r.order].sort((a, b) => C.totals[b] - C.totals[a] || C.net[a] - C.net[b]);
  const done = C.holes.filter((h) => h.complete).length;
  const rows = ranked.map((id, i) => {
    const m = C.money[id];
    const hc = C.hc[id];
    return `<tr class="${i === 0 && C.totals[id] > 0 ? 'lead' : ''}">
      <td class="rank">${i + 1}</td>
      <td class="l"><b>${name(id)}</b><div class="hint">CH ${fmtIdx(hc.ch)} · gets ${hc.strokes}</div></td>
      <td><b>${C.totals[id]}</b></td>
      <td class="${m > 0.004 ? 'money-pos' : m < -0.004 ? 'money-neg' : ''}">${fmtMoney(m)}</td>
      <td>${C.thru[id] ? C.gross[id] : '–'}</td>
      <td>${C.thru[id] ? C.net[id] : '–'}</td>
    </tr>`;
  }).join('');

  const pays = C.payments.length
    ? C.payments.map((p) => `<div class="pay"><span>${name(p.from)} → ${name(p.to)}</span><b>${fmtMoney(p.amt).replace('+', '')}</b></div>`).join('')
    : '<p class="hint">All square so far.</p>';

  const recs = r.order.map((id) => {
    const w = C.wolfRec[id];
    return `<tr><td class="l">${name(id)}</td><td>${w.w}-${w.l}-${w.t}</td><td>${w.lone}</td></tr>`;
  }).join('');

  return `
    <section class="card">
      <h3>${esc(r.course.name)} <small>· ${done}/${r.holeIdxs.length} holes · $${num(C.S.dollarsPerPoint)}/pt</small></h3>
      <div class="tbl-wrap"><table class="board">
        <tr><th></th><th class="l">Player</th><th>Pts</th><th>$</th><th>Gross</th><th>Net</th></tr>${rows}
      </table></div>
    </section>
    <section class="card"><h3>Settle up</h3>${pays}</section>
    <section class="card"><h3>Wolf record</h3>
      <table><tr><th class="l">As wolf</th><th>W-L-T</th><th>Lone/Blind</th></tr>${recs}</table>
    </section>`;
}

function renderBoardView() {
  const r = state.round;
  const C = computeRound(r);
  return `${backBar('Standings', 'play', `<button class="btn sm" data-action="share">${ic('share')} Share</button>`)}${boardHtml(r, C)}`;
}

/* ---------------- round menu ---------------- */
function renderMenu() {
  const r = state.round;
  return `${backBar('Round', 'play')}
    <section class="card">
      <h3>${esc(r.course.name)} <small>· ${esc(r.course.tee.name)} ${r.course.tee.rating}/${r.course.tee.slope}</small></h3>
      <p class="hint">Started ${new Date(r.date).toLocaleString()}</p>
      <p class="hint">Wolf order: ${r.order.map((id) => esc(pname(r, id))).join(' → ')}</p>
      <p class="hint">${r.live ? `${ic('check')} Shared live: anyone unlocked can join from their home screen and enter scores.` : unlocked() ? 'Not shared live.' : `<a href="#sync">Unlock the group</a> to let other phones join live.`}</p>
    </section>
    <section class="card"><details><summary>Game settings</summary>
      <p class="hint">Changes re-score the whole round instantly.</p>${settingsForm(withDefaults(r.settings), 'round')}</details></section>
    <button class="btn primary big block" data-action="finish-round">${ic('check')} Finish &amp; save round</button>
    <button class="btn block" data-action="share">${ic('share')} Share results</button>
    <a class="btn block" href="#home">${ic('home')} Home</a>
    <button class="btn danger block" data-action="abandon-round">${ic('x')} Discard round</button>`;
}

/* ---------------- courses ---------------- */
function renderCourses() {
  const items = state.courses.map((c) => `
    <div class="list-item">
      <div class="grow"><b>${esc(c.name)}</b><div class="sub">Par ${parTotal(c.holes)} · ${c.tees.map((t) => esc(t.name)).join(', ')}</div></div>
      <a class="btn sm" href="#course/${c.id}">${ic('edit')} Edit</a>
    </div>`).join('');
  return `${backBar('Courses')}
    <button class="btn primary big block" data-action="find-course">${ic('locate')} Find a course near me</button>
    <section class="card">${items || '<p class="hint">No saved courses yet. Find one by GPS or name to pull in its scorecard, or enter one by hand.</p>'}</section>
    <button class="btn block" data-action="new-course">${ic('edit')} Enter a scorecard by hand</button>`;
}

/* ---------------- course finder (OpenGolfAPI) ---------------- */
// Free, keyless, US courses. Data © OpenStreetMap contributors (ODbL) via OpenGolfAPI.
const OGA_BASE = 'https://api.opengolfapi.org';
const OGA_ATTRIB = `<p class="attrib">Course data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors (ODbL) via <a href="https://opengolfapi.org/attribution" target="_blank" rel="noopener">OpenGolfAPI</a>. US courses only. Always check against the printed card.</p>`;

async function ogaGet(path) {
  let res;
  try { res = await fetch(OGA_BASE + path, { headers: { Accept: 'application/json' } }); }
  catch { throw new Error("Couldn't reach the course database. Check your connection and try again."); }
  if (!res.ok) throw new Error(`The course database returned an error (${res.status}).`);
  return res.json();
}

function setFind(patch) {
  ui.find = { ...(ui.find || {}), ...patch };
  if (ui.view === 'find') render();
}

function findNearby() {
  if (!navigator.geolocation) { setFind({ status: 'error', error: "This browser can't share its location. Search by name instead." }); return; }
  setFind({ status: 'locating', error: '', results: null });
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude: lat, longitude: lng } = pos.coords;
    setFind({ status: 'loading' });
    try {
      const d = await ogaGet(`/v1/courses/search?lat=${lat.toFixed(4)}&lng=${lng.toFixed(4)}&radius_mi=30&limit=25`);
      setFind({ status: 'done', results: d.courses || [], label: 'Courses near you' });
    } catch (e) { setFind({ status: 'error', error: e.message }); }
  }, (err) => {
    setFind({
      status: 'error',
      error: err.code === 1
        ? 'Location access was blocked. Allow location for this site in your browser settings, or search by name.'
        : "Couldn't get your location. Try again, or search by name.",
    });
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
}

async function findByName(q) {
  q = q.trim();
  if (q.length < 2) return;
  setFind({ status: 'loading', error: '', query: q, results: null });
  try {
    const d = await ogaGet(`/v1/courses/search?q=${encodeURIComponent(q)}&limit=25`);
    setFind({ status: 'done', results: d.courses || [], label: `Results for “${q}”` });
  } catch (e) { setFind({ status: 'error', error: e.message }); }
}

function renderFind() {
  const f = ui.find || (ui.find = { status: 'idle', results: null, query: '' });
  let body = '';
  if (f.status === 'locating') body = `<p class="hint"><span class="spinner"></span>&nbsp; Getting your location…</p>`;
  else if (f.status === 'loading') body = `<p class="hint"><span class="spinner"></span>&nbsp; Searching courses…</p>`;
  else if (f.status === 'importing') body = `<p class="hint"><span class="spinner"></span>&nbsp; Loading the scorecard…</p>`;
  else if (f.status === 'error') body = `<p class="err">${esc(f.error)}</p>`;
  if (f.results && f.status !== 'importing') {
    body += `<div class="eyebrow" style="margin:4px 0 2px">${esc(f.label || '')}</div>` + (f.results.length
      ? f.results.map((c) => `
        <button class="list-item" data-action="import-course" data-id="${esc(c.id)}">
          <div class="grow"><b>${esc(c.course_name || c.name)}</b>
            <div class="sub">${esc([c.city, c.state].filter(Boolean).join(', '))}${c.par ? ` · Par ${esc(c.par)}` : ''}${c.type ? ` · ${esc(c.type)}` : ''}</div></div>
          ${c.distance_mi != null ? `<span class="dist">${Number(c.distance_mi).toFixed(1)} mi</span>` : ''}
          ${ic('right')}
        </button>`).join('')
      : '<p class="hint">No courses found. Try a different name, or enter the scorecard by hand.</p>');
  }
  return `${backBar('Find a course', ui.returnTo || 'courses')}
    <section class="card">
      <button class="btn primary big block" data-action="find-nearby">${ic('locate')} Use my location</button>
      <form class="search-row" data-form="find" autocomplete="off">
        <input type="search" name="q" placeholder="Or search by course name" value="${esc(f.query || '')}" enterkeyhint="search">
        <button class="btn icon primary" type="submit" aria-label="Search">${ic('search')}</button>
      </form>
      <p class="hint">Your location is only sent to OpenGolfAPI to look up nearby courses.</p>
    </section>
    ${body ? `<section class="card">${body}</section>` : ''}
    ${OGA_ATTRIB}`;
}

// Turn an OpenGolfAPI course record into this app's course format.
function mapOgaCourse(c) {
  const warnings = [];
  let rows = Array.isArray(c.holes_data) && c.holes_data.length
    ? c.holes_data.map((h) => ({ n: num(h.number), par: num(h.par), si: num(h.handicap_index), yards: h.yardages || null }))
    : Array.isArray(c.scorecard) ? c.scorecard.map((h) => ({ n: num(h.hole), par: num(h.par), si: num(h.handicap), yards: null })) : [];
  rows.sort((a, b) => a.n - b.n);

  let holes;
  if (rows.length >= 18) {
    holes = rows.slice(0, 18).map((h) => ({ par: h.par, si: h.si, yards: h.yards }));
  } else if (rows.length === 9) {
    // 9-hole course played twice: odd stroke indexes on the front, even on the back.
    const rank = {};
    [...rows].sort((a, b) => (a.si || 99) - (b.si || 99)).forEach((h, i) => { rank[h.n] = i + 1; });
    holes = [...rows, ...rows].map((h, i) => ({ par: h.par, si: i < 9 ? rank[h.n] * 2 - 1 : rank[h.n] * 2, yards: h.yards }));
    warnings.push('This is a 9-hole course, so holes 10–18 repeat the front nine.');
  } else {
    holes = TEMPLATE_PARS.map((p, i) => ({ par: p, si: TEMPLATE_SI[i] }));
    warnings.push('No hole-by-hole scorecard was found. Enter par and stroke index from the card.');
  }
  if (holes.some((h) => !(h.par >= 3 && h.par <= 6))) {
    holes.forEach((h, i) => { if (!(h.par >= 3 && h.par <= 6)) h.par = TEMPLATE_PARS[i]; });
    warnings.push('Some pars were missing. Check them against the card.');
  }
  const sis = holes.map((h) => h.si);
  if (new Set(sis).size !== 18 || sis.some((s) => !(s >= 1 && s <= 18))) {
    holes.forEach((h, i) => { h.si = TEMPLATE_SI[i]; });
    warnings.push('Stroke indexes weren’t available. Placeholder values are filled in, so update them from the card.');
  }
  holes.forEach((h) => { if (!h.yards) delete h.yards; });

  let tees = (c.tees || []).filter((t) => num(t.course_rating) > 0 && num(t.slope) > 0).map((t) => {
    const women = /^f/i.test(t.gender || '');
    const key = String(t.tee_color || t.tee_name || '').toLowerCase();
    const tee = {
      name: `${t.tee_name || t.tee_color || 'Tee'}${women ? ' (W)' : ''}`,
      rating: num(t.course_rating), slope: num(t.slope), _w: women, _y: num(t.yardage),
    };
    if (num(t.par)) tee.par = num(t.par);
    if (key && holes.some((h) => h.yards && h.yards[key])) tee.yardKey = key;
    return tee;
  });
  tees.sort((a, b) => (a._w - b._w) || (b._y - a._y));
  tees = tees.map(({ _w, _y, ...t }) => t);
  if (!tees.length) {
    tees = [{ name: 'White', rating: 70.0, slope: 120 }];
    warnings.push('No tee ratings were found. Enter the course rating and slope from the card.');
  }

  return {
    id: uid(),
    name: c.course_name || c.club_name || 'New course',
    tees, holes, isNew: true, warnings,
    source: { provider: 'OpenGolfAPI', id: c.id, city: c.city || '', state: c.state || '' },
  };
}

async function importCourse(id) {
  setFind({ status: 'importing', error: '' });
  try {
    const c = await ogaGet(`/api/v1/courses/${encodeURIComponent(id)}`);
    const mapped = mapOgaCourse(c);
    const dupe = state.courses.find((x) => x.source && x.source.id === c.id);
    if (dupe && !confirm(`${dupe.name} is already saved. Load a fresh copy of its scorecard?`)) { setFind({ status: 'done' }); return; }
    if (dupe) { mapped.id = dupe.id; mapped.isNew = false; }
    ui.courseEdit = mapped;
    ui.find.status = 'done';
    go('course/' + mapped.id);
  } catch (e) { setFind({ status: 'error', error: e.message }); }
}

function renderCourseEdit() {
  if (!ui.courseEdit || ui.courseEdit.id !== ui.arg) {
    const existing = getCourse(ui.arg);
    ui.courseEdit = existing ? clone(existing) : {
      id: ui.arg, name: '',
      tees: [{ name: 'White', rating: 70.0, slope: 120 }],
      holes: TEMPLATE_PARS.map((p, i) => ({ par: p, si: TEMPLATE_SI[i] })),
      isNew: true,
    };
  }
  const c = ui.courseEdit;
  const tees = c.tees.map((t, i) => `
    <div class="tee-row">
      <input type="text" value="${esc(t.name)}" data-tee="${i}:name" placeholder="Tee name">
      <input type="number" inputmode="decimal" step="0.1" value="${esc(t.rating)}" data-tee="${i}:rating">
      <input type="number" inputmode="numeric" value="${esc(t.slope)}" data-tee="${i}:slope">
      <button class="btn" data-action="remove-tee" data-i="${i}" ${c.tees.length === 1 ? 'disabled' : ''} aria-label="Remove tee">${ic('x')}</button>
    </div>`).join('');

  const half = (start) => c.holes.slice(start, start + 9).map((h, j) => {
    const i = start + j;
    return `<tr><td>${i + 1}</td>
      <td><input type="number" inputmode="numeric" min="3" max="6" value="${esc(h.par)}" data-hole="${i}:par"></td>
      <td><input type="number" inputmode="numeric" min="1" max="18" value="${esc(h.si)}" data-hole="${i}:si"></td></tr>`;
  }).join('');

  const fromApi = c.source && c.source.provider === 'OpenGolfAPI';
  const notice = fromApi
    ? `<div class="notice"><b>Scorecard imported.</b> Check it against the printed card, then save.
        ${(c.warnings || []).map((w) => `<div style="margin-top:6px">• ${esc(w)}</div>`).join('')}</div>`
    : '';
  return `${backBar(c.isNew ? 'Add course' : 'Edit course', ui.returnTo || 'courses')}
    ${notice}
    <section class="card">
      <label class="f"><span>Course name</span><input type="text" value="${esc(c.name)}" data-ce="name" placeholder="e.g. Pine Hills" autocapitalize="words"></label>
    </section>
    <section class="card">
      <h3>Tees</h3>
      <div class="tee-head"><span>Name</span><span>Rating</span><span>Slope</span><span></span></div>
      ${tees}
      <button class="btn sm" data-action="add-tee">${ic('plus')} Add tees</button>
      <p class="hint">Rating and slope are printed on the scorecard (e.g. 71.2 / 128).</p>
    </section>
    <section class="card">
      <h3>Holes <small>· par &amp; stroke index</small></h3>
      <div class="grid2">
        <table class="holes-tbl"><tr><th>#</th><th>Par</th><th>SI</th></tr>${half(0)}</table>
        <table class="holes-tbl"><tr><th>#</th><th>Par</th><th>SI</th></tr>${half(9)}</table>
      </div>
      <p class="hint" id="par-totals">${parSummary(c)}</p>
      <p class="hint">Stroke index (a.k.a. “Handicap” row on the card) ranks holes 1 = hardest … 18 = easiest. Each number should appear once.</p>
    </section>
    <p class="err" id="course-err"></p>
    <button class="btn primary big block" data-action="save-course">${ic('check')} Save course</button>
    ${c.isNew ? '' : `<button class="btn danger block" data-action="delete-course">${ic('x')} Delete course</button>`}
    ${fromApi ? OGA_ATTRIB : ''}`;
}

function parSummary(c) {
  const out = parTotal(c.holes.slice(0, 9));
  const inn = parTotal(c.holes.slice(9));
  return `Out ${out} · In ${inn} · Total par ${out + inn}`;
}

function markDupSI() {
  const c = ui.courseEdit;
  const counts = {};
  c.holes.forEach((h) => { counts[h.si] = (counts[h.si] || 0) + 1; });
  app.querySelectorAll('[data-hole$=":si"]').forEach((el) => {
    const i = +el.dataset.hole.split(':')[0];
    const v = c.holes[i].si;
    el.classList.toggle('dup', counts[v] > 1 || v < 1 || v > 18);
  });
}

function saveCourse() {
  const c = ui.courseEdit;
  const errEl = document.getElementById('course-err');
  const sis = c.holes.map((h) => num(h.si));
  let err = '';
  if (!c.name.trim()) err = 'Give the course a name.';
  else if (c.tees.some((t) => !String(t.name).trim() || !(num(t.slope) >= 55 && num(t.slope) <= 155) || !(num(t.rating) > 20)))
    err = 'Each tee needs a name, a rating, and a slope between 55 and 155.';
  else if (c.holes.some((h) => !(num(h.par) >= 3 && num(h.par) <= 6))) err = 'Every hole needs a par between 3 and 6.';
  else if (new Set(sis).size !== 18 || sis.some((s) => s < 1 || s > 18)) err = 'Stroke indexes must use each number 1–18 exactly once.';
  if (err) { errEl.textContent = err; errEl.scrollIntoView({ block: 'center' }); return; }

  const clean = {
    id: c.id, name: c.name.trim(),
    tees: c.tees.map((t) => {
      const o = { name: String(t.name).trim(), rating: num(t.rating), slope: num(t.slope) };
      if (t.par) o.par = num(t.par);
      if (t.yardKey) o.yardKey = t.yardKey;
      return o;
    }),
    holes: c.holes.map((h) => (h.yards ? { par: num(h.par), si: num(h.si), yards: h.yards } : { par: num(h.par), si: num(h.si) })),
  };
  if (c.source) clean.source = c.source;
  const i = state.courses.findIndex((x) => x.id === c.id);
  if (i >= 0) state.courses[i] = clean; else state.courses.push(clean);
  save();
  ui.courseEdit = null;
  if (ui.returnTo === 'setup') {
    if (!ui.draft) ui.draft = newDraft();
    ui.draft.courseId = clean.id; ui.draft.teeIdx = 0;
  }
  const to = ui.returnTo || 'courses';
  ui.returnTo = null;
  go(to);
}

/* =========================================================================
   Shared data: player directory + round log stored as CSV in the GitHub repo.
   Reads come from raw.githubusercontent.com (public, no token).
   Writes go through a repository_dispatch to a GitHub Action, which needs a
   token that lives only on the scorekeeper's phone.
   ========================================================================= */

function uniquePlayerId(name) {
  const base = slugify(name) || uid();
  let id = base, n = 2;
  while (state.roster.some((p) => p.id === id)) id = `${base}-${n++}`;
  return id;
}

function seedKnownPlayers() {
  if (state.seeded) return;
  KNOWN_PLAYERS.forEach((name) => {
    if (!state.roster.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      state.roster.push({ id: slugify(name), name, index: '', shared: true });
    }
  });
  state.seeded = true;
  save();
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((v) => v !== ''));
  return header ? body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))) : [];
}

// Re-render only when the user isn't typing, so the keyboard doesn't close on them.
function softRender(views) {
  if (views && !views.includes(ui.view)) return;
  const a = document.activeElement;
  if (a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;
  render();
}

function mergeSharedPlayers(rows) {
  rows.forEach((row) => {
    if (!row.name) return;
    let p = state.roster.find((x) => x.id === row.id) || state.roster.find((x) => x.name.toLowerCase() === row.name.toLowerCase());
    const index = row.index === '' ? '' : num(row.index);
    if (!p) {
      state.roster.push({ id: row.id || uniquePlayerId(row.name), name: row.name, index, shared: true });
      return;
    }
    if (row.id && p.id !== row.id && !state.roster.some((x) => x.id === row.id)) p.id = row.id;
    p.shared = true;
    if (!p.dirty) { p.name = row.name; if (index !== '') p.index = index; }
  });
}

/* ---------- group password ----------
   group.json (public) holds a GitHub token for the private data repo, encrypted
   with the group password (PBKDF2 → AES-GCM). Unlocking decrypts it on this phone. */
const b64enc = (bytes) => { let s = ''; new Uint8Array(bytes).forEach((b) => { s += String.fromCharCode(b); }); return btoa(s); };
const b64dec = (s) => Uint8Array.from(atob(String(s).replace(/\s/g, '')), (c) => c.charCodeAt(0));
const utf8b64 = (str) => b64enc(new TextEncoder().encode(str));
const b64utf8 = (s) => new TextDecoder().decode(b64dec(s));
// Not case-sensitive and forgiving about spaces, so it's easy to type on a phone.
const normPass = (p) => String(p).trim().toLowerCase().replace(/\s+/g, ' ');

async function passKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(normPass(password)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function sealGroup(secret, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iter = 600000;
  const key = await passKey(password, salt, iter);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(secret)));
  return { v: 1, kdf: 'PBKDF2-SHA256/AES-GCM', iter, salt: b64enc(salt), iv: b64enc(iv), ct: b64enc(ct) };
}
async function openGroup(cfg, password) {
  const key = await passKey(password, b64dec(cfg.salt), cfg.iter);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64dec(cfg.iv) }, key, b64dec(cfg.ct)); // throws if wrong
  return JSON.parse(new TextDecoder().decode(pt));
}
async function loadGroupConfig() {
  try {
    const res = await fetch('group.json', { cache: 'no-cache' });
    ui.group = res.ok ? await res.json() : null;
  } catch { /* offline: unlocking needs a connection anyway */ }
  ui.groupLoaded = true;
  softRender(['sync']);
}
const unlocked = () => !!(state.sync.token && state.sync.repo);

/* ---------- GitHub API ---------- */
async function gh(path, { method = 'GET', body, etag, raw, token } = {}) {
  const headers = {
    Authorization: `Bearer ${token || state.sync.token}`,
    Accept: raw ? 'application/vnd.github.raw' : 'application/vnd.github+json',
  };
  if (body) headers['Content-Type'] = 'application/json';
  if (etag) headers['If-None-Match'] = etag;
  try {
    return await fetch(`https://api.github.com${path}`, { method, headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
  } catch {
    const e = new Error('offline'); e.offline = true; throw e;
  }
}
const dataPath = (p) => `/repos/${state.sync.repo}/contents/${p}`;

async function pullShared() {
  if (!unlocked()) return;
  try {
    const get = async (name) => {
      const res = await gh(dataPath(`data/${name}.csv`), { raw: true });
      return res.ok ? parseCsv(await res.text()) : null;
    };
    const [players, results] = await Promise.all([get('players'), get('results')]);
    if (players) mergeSharedPlayers(players);
    if (results) state.shared.results = results;
    if (players || results) { state.shared.pulledAt = new Date().toISOString(); save(); }
    softRender(['players', 'setup', 'home', 'sync']);
  } catch { /* offline: keep what we have */ }
}

async function ghDispatch(type, payload) {
  let res;
  try {
    res = await gh(`/repos/${state.sync.repo}/dispatches`, { method: 'POST', body: { event_type: type, client_payload: payload } });
  } catch { throw new Error('No connection. It will send when you’re back online.'); }
  if (res.status === 204) return;
  if ([401, 403, 404].includes(res.status)) throw new Error('GitHub refused the group key. It may have expired; ask the organizer for the new password.');
  throw new Error(`GitHub returned an error (${res.status}). It will retry.`);
}

/* ---------- upload queue (survives app restarts and dead zones) ---------- */
function enqueue(job) {
  state.sync.pending = state.sync.pending.filter((j) => j.key !== job.key);
  state.sync.pending.push(job);
  save();
  flushQueue();
}

let flushing = false;
async function flushQueue() {
  if (flushing || !unlocked() || !state.sync.pending.length) return;
  flushing = true;
  try {
    while (state.sync.pending.length) {
      const job = state.sync.pending[0];
      try {
        if (job.type === 'live-status') await liveSetStatus(job.payload);
        else await ghDispatch(job.type, job.payload);
      } catch (e) {
        state.sync.lastError = e.offline ? 'No connection. It will send when you’re back online.' : e.message;
        save();
        break;
      }
      state.sync.pending.shift();
      state.sync.lastError = '';
      jobDone(job);
      save();
    }
  } finally {
    flushing = false;
    softRender(['sync', 'players', 'hist', 'history', 'home']);
  }
}

function jobDone(job) {
  if (job.type === 'live-status') return;
  const ids = job.type === 'save-round' ? job.payload.round.players.map((p) => p.id) : job.payload.players.map((p) => p.id);
  state.roster.forEach((p) => { if (ids.includes(p.id)) { p.dirty = false; p.shared = true; } });
  if (job.type === 'save-round') {
    const r = state.history.find((x) => x.id === job.payload.round.id);
    if (r) r.syncedAt = new Date().toISOString();
  }
}

/* ---------- live rounds ----------
   A round in progress is shared as live/<date>_<id>.json in the data repo.
   Each phone keeps a list of the edits it made (ops). To sync, it reads the
   latest file, replays its own unsent ops on top, and writes it back using the
   file's sha. If another phone wrote first, GitHub rejects the write and we
   re-read and replay again, so simultaneous edits on different cells all land. */
const LIVE_FIELDS = ['id', 'date', 'course', 'holeIdxs', 'players', 'order', 'settings', 'holes'];
const livePath = (file) => dataPath(`live/${file}`);
const liveDoc = (r, status) => ({
  v: 1, id: r.id, status, updatedAt: new Date().toISOString(),
  round: Object.fromEntries(LIVE_FIELDS.map((k) => [k, clone(r[k])])),
});

function applyOp(obj, op) {
  let x = obj;
  for (let i = 0; i < op.p.length - 1; i++) {
    const k = op.p[i];
    if (x[k] == null || typeof x[k] !== 'object') x[k] = {};
    x = x[k];
  }
  const last = op.p[op.p.length - 1];
  if (op.v === null) delete x[last]; else x[last] = clone(op.v);
}

let liveTimer = null;
function liveOp(path, value) {
  const r = state.round;
  if (!r || !r.live) return;
  r.live.pending.push({ p: path.map(String), v: value === undefined ? null : clone(value) });
  save();
  clearTimeout(liveTimer);
  liveTimer = setTimeout(liveSync, 700);
}

function adoptRemote(r, remoteRound) {
  LIVE_FIELDS.forEach((k) => { if (remoteRound[k] !== undefined) r[k] = clone(remoteRound[k]); });
  r.live.pending.forEach((op) => applyOp(r, op));
}

async function readLive(file, etag) {
  const res = await gh(livePath(file), { etag });
  if (res.status === 304) return { unchanged: true };
  if (res.status === 404) return { missing: true };
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  const j = await res.json();
  return { doc: JSON.parse(b64utf8(j.content)), sha: j.sha, etag: res.headers.get('ETag') };
}

async function writeLive(file, doc, sha, message) {
  const body = { message, content: utf8b64(JSON.stringify(doc, null, 1)) };
  if (sha) body.sha = sha;
  return gh(livePath(file), { method: 'PUT', body });
}

let liveBusy = false;
async function liveSync() {
  const r = state.round;
  if (!r || !r.live || !unlocked() || liveBusy) return;
  liveBusy = true;
  const L = r.live;
  try {
    // 1. Pull. A conditional request is free when nothing changed.
    const cur = await readLive(L.file, L.pending.length ? null : L.etag);
    if (cur.missing && L.sha) { liveStopped(r); return; }
    if (cur.doc) {
      if (cur.doc.status !== 'live') { liveEnded(r, cur.doc); return; }
      L.sha = cur.sha; L.etag = cur.etag;
      adoptRemote(r, cur.doc.round);
    }
    // 2. Push our edits (or create the file the first time).
    for (let attempt = 0; (L.pending.length || !L.sha) && attempt < 4; attempt++) {
      const sent = L.pending.length;
      const put = await writeLive(L.file, liveDoc(r, 'live'), L.sha, `Live: ${r.course.name}`);
      if (put.ok) {
        const j = await put.json();
        L.sha = j.content.sha; L.etag = null;
        L.pending.splice(0, sent);
        break;
      }
      if (put.status !== 409 && put.status !== 422) throw new Error(`GitHub returned ${put.status}`);
      const fresh = await readLive(L.file); // someone else saved first: re-read and replay
      if (fresh.doc) {
        if (fresh.doc.status !== 'live') { liveEnded(r, fresh.doc); return; }
        L.sha = fresh.sha; L.etag = fresh.etag;
        adoptRemote(r, fresh.doc.round);
      }
    }
    L.error = ''; L.syncedAt = Date.now();
  } catch (e) {
    L.error = e.offline ? 'offline' : e.message;
  } finally {
    liveBusy = false;
    if (state.round === r) save();
    softRender(ROUND_VIEWS);
  }
}

// Another phone finished or discarded the round.
function liveEnded(r, doc) {
  if (state.round !== r) return;
  LIVE_FIELDS.forEach((k) => { if (doc.round && doc.round[k] !== undefined) r[k] = doc.round[k]; });
  delete r.live;
  state.round = null;
  if (doc.status === 'finished') {
    r.finishedAt = doc.updatedAt;
    r.syncedAt = doc.updatedAt;
    r.savedElsewhere = true;
    state.history.unshift(r);
    ui.flash = 'The round was finished on another phone.';
    save();
    go('hist/' + r.id);
  } else {
    ui.flash = 'The round was discarded on another phone.';
    save();
    go('home');
  }
}

// The live file disappeared: keep playing on this phone, just stop sharing.
function liveStopped(r) {
  delete r.live;
  ui.flash = 'Live sharing stopped for this round. Scores on this phone are kept.';
  save();
}

// Mark a live round finished/discarded (queued, so it works from a dead zone).
async function liveSetStatus({ file, status, ops }) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await readLive(file);
    if (cur.missing || cur.doc.status !== 'live') return;
    const doc = { ...cur.doc, status, updatedAt: new Date().toISOString() };
    (ops || []).forEach((op) => applyOp(doc.round, op));
    const put = await writeLive(file, doc, cur.sha, `Round ${status}`);
    if (put.ok) return;
    if (put.status !== 409 && put.status !== 422) throw new Error(`GitHub returned ${put.status}`);
  }
  throw new Error('Couldn’t update the live round. It will retry.');
}

function startLive(r) {
  if (!unlocked()) return;
  r.live = { file: `${localDate(r.date)}_${r.id}.json`, sha: null, etag: null, pending: [] };
  save();
  liveSync();
}

async function refreshLiveList(force) {
  if (!unlocked()) { ui.liveList = []; return; }
  if (!force && ui.liveAt && Date.now() - ui.liveAt < 20000) return;
  ui.liveAt = Date.now();
  try {
    const res = await gh(dataPath('live'));
    if (!res.ok) return;
    const recent = [localDate(), localDate(Date.now() - 86400000)];
    const files = (await res.json()).filter((f) => f.name.endsWith('.json') && recent.includes(f.name.slice(0, 10)));
    const docs = await Promise.all(files.map(async (f) => {
      const g = await gh(dataPath(`live/${f.name}`), { raw: true });
      return g.ok ? { ...(await g.json()), file: f.name } : null;
    }));
    ui.liveList = docs.filter((d) => d && d.status === 'live' && Date.now() - Date.parse(d.updatedAt) < 12 * 3600000 &&
      !(state.round && state.round.id === d.id));
  } catch { /* offline */ }
  softRender(['home']);
}

async function joinLive(file) {
  if (state.round && !confirm('Leave the round on this phone and join this one instead?')) return;
  let cur;
  try { cur = await readLive(file); } catch { alert('No connection. Try again when you have signal.'); return; }
  if (!cur.doc || cur.doc.status !== 'live') { alert('That round has ended.'); refreshLiveList(true); return; }
  const r = { ...clone(cur.doc.round), current: 0, live: { file, sha: cur.sha, etag: cur.etag, pending: [], joined: true } };
  const C = computeRound(r);
  const open = C.holes.findIndex((h) => !h.complete);
  r.current = open < 0 ? C.holes.length - 1 : open;
  state.round = r;
  ui.liveList = (ui.liveList || []).filter((d) => d.file !== file);
  save();
  go('play');
}

function liveListCard() {
  if (!unlocked()) return '';
  refreshLiveList(); // throttled; re-renders home when it has news
  const list = ui.liveList || [];
  if (!list.length) return '';
  return `<section class="card">
    <div class="row"><div class="eyebrow spacer">Live rounds</div>
      <button class="btn sm ghost" data-action="refresh-live" aria-label="Refresh">${ic('refresh')}</button></div>
    ${list.map((d) => {
      const r = d.round;
      const names = (r.order || []).map((id) => pname(r, id)).join(', ');
      const done = Object.values(r.holes || {}).filter((h) => h && h.decision && r.order.every((id) => h.scores && h.scores[id] != null)).length;
      return `<div class="list-item">
        <div class="grow"><b>${esc(r.course.name)}</b><div class="sub">${esc(names)} · ${done}/${r.holeIdxs.length} holes</div></div>
        <button class="btn primary sm" data-action="join-live" data-file="${esc(d.file)}">Join</button>
      </div>`;
    }).join('')}
  </section>`;
}

function liveBadge(r) {
  if (!r.live) return '';
  const L = r.live;
  const txt = L.error === 'offline' ? 'Offline · will sync' : L.error ? 'Sync problem · retrying'
    : (L.pending.length || !L.sha) ? 'Syncing…' : 'Live · synced';
  return `<div class="live-line ${L.error ? 'warn' : ''}"><span class="dot"></span>${txt}</div>`;
}

function buildRoundPayload(r) {
  const C = computeRound(r);
  const date = localDate(r.date);
  const players = r.order.map((id) => {
    const p = r.players.find((x) => x.id === id);
    const w = C.wolfRec[id];
    return {
      id, name: p.name, index: p.index, course_handicap: C.hc[id].ch, strokes: C.hc[id].strokes,
      holes_played: C.thru[id], gross: C.gross[id], net: C.net[id], points: C.totals[id],
      money: Math.round(C.money[id] * 100) / 100, wolf_w: w.w, wolf_l: w.l, wolf_t: w.t,
    };
  });
  const holes = C.holes.filter((h) => r.order.some((id) => h.gross[id] != null)).map((h) => ({
    hole: h.num, par: h.par, si: h.si, wolf_call: h.decision ? h.decision.type : '',
    scores: r.order.filter((id) => h.gross[id] != null).map((id) => ({
      player_id: id, gross: h.gross[id], strokes: h.strokes[id], net: h.net[id], points: h.pts[id] || 0,
      role: id === h.wolf ? 'wolf' : h.wolfTeam ? (h.wolfTeam.includes(id) ? 'partner' : 'opponent') : '',
    })),
  }));
  return {
    summary: `${r.course.name} ${date}`,
    round: {
      id: r.id, date, course: r.course.name, tee: r.course.tee.name, rating: r.course.tee.rating, slope: r.course.tee.slope,
      holes_played: C.holes.filter((h) => h.complete).length, dollars_per_point: num(C.S.dollarsPerPoint), players, holes,
    },
  };
}

function queueRound(r) {
  enqueue({ key: 'round:' + r.id, type: 'save-round', payload: buildRoundPayload(r) });
}

function playerStats(p) {
  const rows = state.shared.results.filter((x) => x.player_id === p.id || x.player.toLowerCase() === p.name.toLowerCase());
  if (!rows.length) return '';
  const money = rows.reduce((a, x) => a + num(x.money), 0);
  const last = rows.map((x) => x.date).sort().pop();
  return `${plural(rows.length, 'round')} · <span class="${money > 0.004 ? 'money-pos' : money < -0.004 ? 'money-neg' : ''}">${fmtMoney(money)}</span> · last ${esc(last)}`;
}

function syncStatusLine() {
  if (!unlocked()) return `<a href="#sync">Unlock the group</a> to share players, results and live scoring.`;
  const n = state.sync.pending.length;
  if (n) return `${plural(n, 'upload')} waiting${state.sync.lastError ? ` · ${esc(state.sync.lastError)}` : ''} · <a href="#sync">Details</a>`;
  return `Group unlocked · <a href="#sync">Details</a>`;
}

/* ---------------- player directory ---------------- */
function renderRoster() {
  const list = [...state.roster].sort((a, b) => a.name.localeCompare(b.name));
  const items = list.map((p) => {
    const stats = playerStats(p);
    return `
    <div class="list-item dir-row">
      <div class="grow">
        <input type="text" value="${esc(p.name)}" data-roster="${p.id}:name" aria-label="Name">
        <div class="sub">${stats || (p.shared ? 'No shared rounds yet' : 'On this phone only')}${p.dirty ? ' · <b>not saved to group</b>' : ''}</div>
      </div>
      <div class="idx-col"><input type="number" inputmode="decimal" step="0.1" placeholder="—" value="${esc(p.index)}" data-roster="${p.id}:index" aria-label="Handicap index for ${esc(p.name)}"></div>
      ${p.shared ? '<span style="width:46px"></span>' : `<button class="btn icon ghost" data-action="delete-roster" data-id="${p.id}" aria-label="Delete">${ic('x')}</button>`}
    </div>`;
  }).join('');
  const dirty = state.roster.filter((p) => p.dirty).length;
  const pulled = state.shared.pulledAt ? `Directory updated ${new Date(state.shared.pulledAt).toLocaleString()}` : '';
  return `${backBar('Players', 'home', `<button class="btn sm" data-action="refresh-shared" aria-label="Refresh">${ic('refresh')} Refresh</button>`)}
    <div class="notice">${syncStatusLine()}</div>
    <section class="card">
      <div class="row hint"><span class="spacer">Name</span><span style="width:126px">Index</span></div>
      ${items || '<p class="hint">No players yet.</p>'}
    </section>
    ${dirty ? (unlocked()
      ? `<button class="btn primary big block" data-action="push-players">${ic('share')} Save ${plural(dirty, 'change')} to group</button>`
      : `<a class="btn primary block" href="#sync">${ic('share')} Unlock the group to save ${plural(dirty, 'change')}</a>`) : ''}
    <button class="btn block" data-action="add-roster-new">${ic('plus')} Add player</button>
    <p class="hint">Handicap indexes are pulled in when you set up a round. ${pulled}</p>`;
}

/* ---------------- shared data setup ---------------- */
/* ---------------- group screen (unlock + organizer setup) ---------------- */
function renderSync() {
  if (!ui.groupLoaded) loadGroupConfig();
  const s = state.sync;
  const n = s.pending.length;
  let main;
  if (unlocked()) {
    main = `<section class="card">
      <h3>${ic('check')} Unlocked</h3>
      <p>This phone can see the player directory, save finished rounds and join live rounds.</p>
      ${n ? `<div class="notice">${plural(n, 'upload')} waiting.${s.lastError ? ` ${esc(s.lastError)}` : ''}</div>
        <button class="btn block" data-action="flush">${ic('share')} Send now</button>` : '<p class="hint">Everything is uploaded.</p>'}
      <button class="btn danger" data-action="lock">Lock this phone</button>
    </section>`;
  } else if (!ui.groupLoaded) {
    main = `<section class="card"><p class="hint"><span class="spinner"></span>&nbsp; Loading…</p></section>`;
  } else if (ui.group) {
    main = `<section class="card">
      <h3>Unlock the group</h3>
      <p>Enter the group password to share players, results and live scoring. You only need to do this once on each phone.</p>
      <form data-form="unlock" autocomplete="off">
        <label class="f"><span>Group password</span>
          <input type="password" name="pw" autocapitalize="none" autocomplete="current-password" enterkeyhint="go"></label>
        <button class="btn primary big block" type="submit">${ic('check')} Unlock</button>
      </form>
      <p id="unlock-msg" class="hint"></p>
    </section>`;
  } else {
    main = `<section class="card"><h3>Not set up yet</h3>
      <p>The group password hasn't been created. The organizer can set it up below.</p></section>`;
  }
  return `${backBar('Group')}
    ${main}
    <section class="card">
      <details ${(!ui.group && ui.groupLoaded) || ui.setupOut ? 'open' : ''}><summary>Organizer: set up or change the password</summary>
        <ol class="hint" style="padding-left:18px">
          <li>On GitHub, create a <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a>:
            repository access <b>Only select repositories → ${esc(DATA_REPO.split('/')[1])}</b>; permissions <b>Contents: Read and write</b>.</li>
          <li>Paste it below and choose a password: three or four random words is ideal. It isn't case-sensitive.</li>
          <li>Save the generated <code>group.json</code> to the app repo with the button that appears. Everyone then unlocks with the password.</li>
        </ol>
        <form data-form="setup" autocomplete="off">
          <label class="f"><span>Token for ${esc(DATA_REPO)}</span><input type="password" name="token" placeholder="github_pat_…"></label>
          <label class="f"><span>New group password</span><input type="password" name="pw1" autocapitalize="none" autocomplete="new-password"></label>
          <label class="f"><span>Repeat password</span><input type="password" name="pw2" autocapitalize="none" autocomplete="new-password"></label>
          <button class="btn primary block" type="submit">Create group key</button>
        </form>
        <div id="setup-out">${ui.setupOut || ''}</div>
      </details>
    </section>`;
}

async function checkDataToken(token) {
  const res = await gh(`/repos/${DATA_REPO}`, { token });
  if (res.status === 401) throw new Error('That token isn’t valid.');
  if (!res.ok) throw new Error(`GitHub said ${res.status}. Make sure the token has access to ${DATA_REPO}.`);
  const repo = await res.json();
  if (repo.permissions && !repo.permissions.push) throw new Error('The token can read the data repo but not write to it. Give it Contents: Read and write.');
}

async function unlockGroup(form) {
  const msg = document.getElementById('unlock-msg');
  const pw = form.elements.pw.value;
  if (!pw.trim()) return;
  msg.innerHTML = '<span class="spinner"></span>&nbsp; Unlocking…';
  let secret;
  try { secret = await openGroup(ui.group, pw); }
  catch { msg.textContent = 'Wrong password.'; return; }
  try { await checkDataToken(secret.token); }
  catch (e) { msg.textContent = e.offline ? 'No connection. Try again when you have signal.' : `${e.message} Ask the organizer to reset the group key.`; return; }
  state.sync.token = secret.token;
  state.sync.repo = secret.repo || DATA_REPO;
  state.sync.lastError = '';
  save();
  ui.flash = 'Group unlocked.';
  pullShared(); flushQueue(); refreshLiveList(true);
  go('home');
}

async function setupGroup(form) {
  const out = document.getElementById('setup-out');
  const token = form.elements.token.value.trim();
  const pw1 = form.elements.pw1.value, pw2 = form.elements.pw2.value;
  const fail = (m) => { out.innerHTML = `<p class="err">${esc(m)}</p>`; };
  if (!token) return fail('Paste the token first.');
  if (normPass(pw1).length < 12) return fail('Use a longer password: at least 12 characters, ideally three or four random words.');
  if (normPass(pw1) !== normPass(pw2)) return fail('The passwords don’t match.');
  out.innerHTML = '<p class="hint"><span class="spinner"></span>&nbsp; Checking the token and encrypting…</p>';
  try { await checkDataToken(token); }
  catch (e) { return fail(e.offline ? 'No connection.' : e.message); }
  const cfg = await sealGroup({ token, repo: DATA_REPO }, pw1);
  const json = JSON.stringify(cfg, null, 2);
  const saveUrl = ui.group
    ? `https://github.com/${APP_REPO}/edit/main/group.json`
    : `https://github.com/${APP_REPO}/new/main?filename=group.json&value=${encodeURIComponent(json)}`;
  ui.setupOut = `
    <div class="notice"><b>Group key created.</b> It's encrypted, so it's safe to publish.
      ${ui.group ? 'Open the existing file on GitHub, replace its contents with this, and commit.' : 'Open GitHub, then press “Commit changes”.'}</div>
    <textarea readonly class="code-box" id="group-json">${esc(json)}</textarea>
    <div class="row wrap">
      <button class="btn" data-action="copy-group">${ic('card')} Copy</button>
      <a class="btn primary" href="${saveUrl}" target="_blank" rel="noopener">${ic('share')} Save on GitHub</a>
    </div>
    <p class="hint">This phone is now unlocked. Others can unlock about a minute after you commit.</p>`;
  state.sync.token = token;
  state.sync.repo = DATA_REPO;
  save();
  pullShared(); flushQueue();
  render();
}

/* ---------------- history ---------------- */
function roundSummary(r) {
  const C = computeRound(r);
  const top = Math.max(...r.order.map((id) => C.totals[id]));
  const winners = r.order.filter((id) => C.totals[id] === top).map((id) => pname(r, id));
  return { C, winners, top };
}

function renderHistory() {
  const items = state.history.map((r) => {
    const { winners, top } = roundSummary(r);
    return `<a class="list-item" href="#hist/${r.id}" style="color:inherit;text-decoration:none">
      <div class="grow"><b>${esc(r.course.name)}</b>
        <div class="sub">${new Date(r.date).toLocaleDateString()} · ${r.players.map((p) => esc(p.name)).join(', ')}</div>
        <div class="sub">${ic('trophy')} ${esc(winners.join(' & '))} (${top} pts)</div></div>${ic('right')}</a>`;
  }).join('');
  return `${backBar('History')}<section class="card">${items || '<p class="hint">Finished rounds show up here.</p>'}</section>`;
}

function renderHistoryDetail() {
  const r = state.history.find((x) => x.id === ui.arg);
  if (!r) return `${backBar('Round', 'history')}<p class="hint">Round not found.</p>`;
  const C = computeRound(r);
  const pending = state.sync.pending.some((j) => j.key === 'round:' + r.id);
  const status = r.savedElsewhere
    ? `${ic('check')} Finished and saved to the group log by another phone.`
    : r.syncedAt
    ? `${ic('check')} Saved to the group log ${new Date(r.syncedAt).toLocaleString()}`
    : pending
      ? (unlocked() ? `Waiting to upload${state.sync.lastError ? `: ${esc(state.sync.lastError)}` : '…'}` : 'Will upload once this phone is <a href="#sync">unlocked</a>.')
      : 'Not saved to the group log.';
  return `${backBar(new Date(r.date).toLocaleDateString(), 'history', `<button class="btn sm" data-action="share" data-id="${r.id}">${ic('share')} Share</button>`)}
    <div class="notice row wrap"><span class="spacer">${status}</span>
      ${unlocked() && !pending ? `<button class="btn sm" data-action="resend-round" data-id="${r.id}">${r.syncedAt ? 'Re-send' : 'Upload'}</button>` : ''}</div>
    ${boardHtml(r, C)}
    <section class="card"><h3>Scorecard</h3>${cardTable(r, C, false)}</section>
    <button class="btn danger block" data-action="delete-history" data-id="${r.id}">Delete this round</button>`;
}

/* ---------------- rules ---------------- */
function renderRules() {
  const P = withDefaults(state.lastSettings).points;
  return `${backBar('How to play Wolf')}
  <section class="card rules">
    <h3>The basics</h3>
    <ul>
      <li>Set a tee-off order. The wolf rotates each hole: player 1 on hole 1, player 2 on hole 2, and so on.</li>
      <li>The wolf tees off first (or last, depending on your group) and watches each drive. Right after a player hits, the wolf can pick them as a partner. Once the next player tees off, that player can't be picked.</li>
      <li>If the wolf passes on everyone, they play <b>Lone Wolf</b>, one against the rest.</li>
      <li>A <b>Blind Wolf</b> is declared before anyone tees off, for bigger stakes.</li>
      <li>Each side counts its best (net) ball. The lower score wins the hole; equal scores halve it.</li>
    </ul>
    <h3>Points <small>(the defaults; change them in settings)</small></h3>
    <ul>
      <li>Wolf + partner win: <b>${P.teamWin}</b> each. The others win instead: <b>${P.oppWin}</b> each.</li>
      <li>Lone Wolf wins: <b>${P.loneWin}</b>. Lone Wolf loses: <b>${P.loneLoss}</b> to each opponent.</li>
      <li>Blind Wolf wins: <b>${P.blindWin}</b>. Blind Wolf loses: <b>${P.blindLoss}</b> to each opponent.</li>
    </ul>
    <h3>The final holes</h3>
    <p>With four players, 16 holes rotate evenly. By default the player in <b>last place</b> is the wolf on 17 and 18 so they can catch up. If there's a tie for last, change the wolf in “Hole options”.</p>
    <h3>Handicaps</h3>
    <p>The app works out each player's course handicap (index × slope ÷ 113 + rating − par), applies the allowance, and by default plays everyone off the low handicap. Strokes go on holes by stroke index; the dots show where.</p>
    <h3>Paying up</h3>
    <p>At the end, each player settles the points difference with every other player at the $/point rate. The Standings tab shows the fewest payments needed to square up.</p>
  </section>`;
}

/* =========================================================================
   Actions
   ========================================================================= */

function holeData(r, hi) {
  if (!r.holes[hi]) r.holes[hi] = { decision: null, scores: {} };
  if (!r.holes[hi].scores) r.holes[hi].scores = {};
  return r.holes[hi];
}

function shareText(r) {
  const C = computeRound(r);
  const done = C.holes.filter((h) => h.complete).length;
  const ranked = [...r.order].sort((a, b) => C.totals[b] - C.totals[a]);
  const lines = [
    `🐺 Wolf at ${r.course.name}, ${new Date(r.date).toLocaleDateString()} (${done}/${r.holeIdxs.length} holes)`,
    ...ranked.map((id, i) => `${i + 1}. ${pname(r, id)}: ${C.totals[id]} pts (${fmtMoney(C.money[id])})`),
  ];
  if (C.payments.length) {
    lines.push('', 'Settle up:');
    C.payments.forEach((p) => lines.push(`${pname(r, p.from)} pays ${pname(r, p.to)} ${fmtMoney(p.amt).replace('+', '')}`));
  }
  return lines.join('\n');
}

const actions = {
  go: (d) => go(d.to),

  'new-round': () => { ui.draft = newDraft(); go('setup'); },
  'holes-mode': (d) => { ui.draft.holesMode = d.v; render(); },
  'add-player': () => {
    if (ui.draft.players.length >= MAX_PLAYERS) return;
    ui.draft.players.push({ id: uid(), name: '', index: 0 });
    render();
    const inputs = app.querySelectorAll('[data-dp$=":name"]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  },
  'add-roster': (d) => {
    if (ui.draft.players.length >= MAX_PLAYERS) { alert(`Wolf supports up to ${MAX_PLAYERS} players.`); return; }
    const p = state.roster.find((x) => x.id === d.id);
    if (p) ui.draft.players.push({ id: p.id, name: p.name, index: p.index });
    render();
  },
  'remove-player': (d) => { ui.draft.players.splice(+d.i, 1); render(); },
  'move-player': (d) => {
    const ps = ui.draft.players; const i = +d.i; const j = i + +d.dir;
    if (j < 0 || j >= ps.length) return;
    [ps[i], ps[j]] = [ps[j], ps[i]];
    render();
  },
  shuffle: () => {
    const ps = ui.draft.players;
    for (let i = ps.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ps[i], ps[j]] = [ps[j], ps[i]]; }
    render();
  },
  'start-round': startRound,

  goto: (d) => { state.round.current = +d.k; save(); render(); },
  'goto-play': (d) => { state.round.current = +d.k; save(); go('play'); },
  step: (d) => {
    const r = state.round;
    r.current = Math.max(0, Math.min(r.holeIdxs.length - 1, r.current + +d.d));
    save(); render(); window.scrollTo(0, 0);
  },
  decide: (d) => {
    const r = state.round;
    const hi = r.holeIdxs[r.current];
    const hd = holeData(r, hi);
    const cur = hd.decision;
    const same = cur && cur.type === d.type && (d.type !== 'partner' || cur.partner === d.pid);
    hd.decision = same ? null : d.type === 'partner' ? { type: 'partner', partner: d.pid } : { type: d.type };
    liveOp(['holes', hi, 'decision'], hd.decision);
    save(); render();
  },
  score: (d) => {
    const r = state.round;
    const hi = r.holeIdxs[r.current];
    const par = num(r.course.holes[hi].par);
    const hd = holeData(r, hi);
    const g = hd.scores[d.pid];
    const delta = +d.d;
    let v;
    if (g == null) v = par + delta;
    else v = delta === 0 ? g : g + delta;
    hd.scores[d.pid] = Math.max(1, Math.min(20, v));
    liveOp(['holes', hi, 'scores', d.pid], hd.scores[d.pid]);
    save(); render();
  },
  'clear-hole': () => {
    if (!confirm('Clear the wolf call and all scores on this hole?')) return;
    const r = state.round;
    const hi = r.holeIdxs[r.current];
    delete r.holes[hi];
    liveOp(['holes', hi], null);
    save(); render();
  },
  'finish-round': () => {
    const r = state.round;
    const C = computeRound(r);
    const open = C.holes.filter((h) => !h.complete).length;
    if (open && !confirm(`${plural(open, 'hole')} not finished. Save the round anyway?`)) return;
    r.finishedAt = new Date().toISOString();
    if (r.live) {
      // Tell the other phones (and send any last edits), then stop sharing.
      enqueue({ key: 'live:' + r.id, type: 'live-status', payload: { file: r.live.file, status: 'finished', ops: r.live.pending } });
      delete r.live;
    }
    state.history.unshift(r);
    state.round = null;
    save();
    queueRound(r); // uploads now if the group is unlocked, or later once it is
    go('hist/' + r.id);
  },
  'abandon-round': () => {
    const r = state.round;
    if (!confirm(r.live ? 'Discard this round for everyone in it? This cannot be undone.' : 'Discard this round? This cannot be undone.')) return;
    if (r.live) enqueue({ key: 'live:' + r.id, type: 'live-status', payload: { file: r.live.file, status: 'abandoned' } });
    state.round = null; save(); go('home');
  },
  'join-live': (d) => joinLive(d.file),
  'refresh-live': () => refreshLiveList(true),
  lock: () => {
    if (!confirm('Lock this phone? You’ll need the group password to unlock it again.')) return;
    state.sync.token = ''; state.sync.repo = ''; save(); render();
  },
  'copy-group': async () => {
    const el = document.getElementById('group-json');
    try { await navigator.clipboard.writeText(el.value); alert('Copied.'); } catch { el.select(); }
  },
  share: async (d) => {
    const r = d.id ? state.history.find((x) => x.id === d.id) : state.round;
    if (!r) return;
    const text = shareText(r);
    try {
      if (navigator.share) { await navigator.share({ title: 'Wolf results', text }); return; }
      await navigator.clipboard.writeText(text);
      alert('Results copied to clipboard.');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      prompt('Copy the results:', text);
    }
  },

  'new-course': (d) => { ui.returnTo = d.return || null; ui.courseEdit = null; go('course/' + uid()); },
  'find-course': (d) => { ui.returnTo = d.return || null; go('find'); },
  'find-nearby': () => findNearby(),
  'import-course': (d) => importCourse(d.id),
  'add-tee': () => { ui.courseEdit.tees.push({ name: '', rating: 70.0, slope: 120 }); render(); },
  'remove-tee': (d) => { ui.courseEdit.tees.splice(+d.i, 1); render(); },
  'save-course': saveCourse,
  'delete-course': () => {
    if (!confirm('Delete this course? Saved rounds keep their own copy.')) return;
    state.courses = state.courses.filter((c) => c.id !== ui.courseEdit.id);
    ui.courseEdit = null; save(); go('courses');
  },

  'delete-roster': (d) => {
    if (!confirm('Remove this player from this phone?')) return;
    state.roster = state.roster.filter((p) => p.id !== d.id); save(); render();
  },
  'add-roster-new': () => {
    state.roster.push({ id: uniquePlayerId('new-player'), name: 'New player', index: '', dirty: true }); save(); render();
    const inputs = app.querySelectorAll('[data-roster$=":name"]');
    if (inputs.length) { const el = inputs[inputs.length - 1]; el.focus(); el.select(); }
  },
  'refresh-shared': () => pullShared(),
  'push-players': () => {
    const dirty = state.roster.filter((p) => p.dirty && p.name.trim());
    if (!dirty.length) return;
    // Players added on this phone get an id from their name, e.g. "nick-harris".
    dirty.forEach((p) => {
      if (!p.shared && /^new-player/.test(p.id)) { p.id = ''; p.id = uniquePlayerId(p.name); }
    });
    enqueue({
      key: 'players', type: 'update-players',
      payload: { summary: `${plural(dirty.length, 'player')}`, players: dirty.map((p) => ({ id: p.id, name: p.name.trim(), index: p.index })) },
    });
    render();
  },
  flush: () => flushQueue(),
  'resend-round': (d) => {
    const r = state.history.find((x) => x.id === d.id);
    if (r) { queueRound(r); render(); }
  },
  'delete-history': (d) => {
    if (!confirm('Delete this round from history?')) return;
    state.history = state.history.filter((r) => r.id !== d.id); save(); go('history');
  },
};

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-action]');
  if (!t || t.disabled) return;
  const fn = actions[t.dataset.action];
  if (fn) { e.preventDefault(); fn(t.dataset, t); }
});

// Field edits update the model in place. We avoid re-rendering on every keystroke
// so the on-screen keyboard doesn't lose focus.
function onField(el, committed) {
  const ds = el.dataset;
  const val = el.type === 'checkbox' ? el.checked : el.value;

  if (ds.set) {
    if (ds.scope === 'round') state.round.settings = withDefaults(state.round.settings);
    const obj = ds.scope === 'round' ? state.round.settings : ui.draft.settings;
    const v = el.type === 'checkbox' ? val : el.tagName === 'SELECT' ? val : num(val);
    setPath(obj, ds.set, v);
    if (ds.scope === 'round') {
      if (committed) liveOp(['settings', ...ds.set.split('.')], v);
      save();
    }
    return;
  }
  if (ds.draft && committed) {
    if (ds.draft === 'courseId') { ui.draft.courseId = val; ui.draft.teeIdx = 0; }
    else if (ds.draft === 'teeIdx') ui.draft.teeIdx = +val;
    render();
    return;
  }
  if (ds.dp) {
    const [i, f] = ds.dp.split(':');
    const p = ui.draft.players[+i];
    p[f] = f === 'index' ? (val === '' ? '' : num(val)) : val;
    if (f === 'index') { const chEl = app.querySelector(`[data-ch="${i}"]`); if (chEl) chEl.textContent = draftCH(p); }
    return;
  }
  if (ds.ce) { ui.courseEdit[ds.ce] = val; return; }
  if (ds.tee) {
    const [i, f] = ds.tee.split(':');
    ui.courseEdit.tees[+i][f] = f === 'name' ? val : num(val);
    return;
  }
  if (ds.hole) {
    const [i, f] = ds.hole.split(':');
    ui.courseEdit.holes[+i][f] = num(val);
    const tot = document.getElementById('par-totals');
    if (tot) tot.textContent = parSummary(ui.courseEdit);
    markDupSI();
    return;
  }
  if (ds.roster) {
    const [id, f] = ds.roster.split(':');
    const p = state.roster.find((x) => x.id === id);
    if (p) { p[f] = f === 'index' ? (val === '' ? '' : num(val)) : val; p.dirty = true; save(); }
    return;
  }
  if (ds.wolfOverride != null && committed) {
    const hd = holeData(state.round, +ds.wolfOverride);
    hd.wolfOverride = val || null;
    liveOp(['holes', ds.wolfOverride, 'wolfOverride'], hd.wolfOverride);
    save(); render();
  }
}
document.addEventListener('submit', (e) => {
  const form = e.target.dataset.form;
  if (!form) return;
  e.preventDefault();
  if (form === 'find') {
    const input = e.target.elements.q;
    input.blur();
    findByName(input.value);
  } else if (form === 'unlock') unlockGroup(e.target);
  else if (form === 'setup') setupGroup(e.target);
});
document.addEventListener('input', (e) => onField(e.target, false));
document.addEventListener('change', (e) => onField(e.target, true));

/* ---------------- boot ---------------- */
seedKnownPlayers();
route();
loadGroupConfig();
pullShared();
flushQueue();
liveSync();
window.addEventListener('online', () => { flushQueue(); liveSync(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { liveSync(); flushQueue(); refreshLiveList(); }
});
// Check for other phones' edits every 8 seconds while a live round is on screen.
setInterval(() => {
  if (state.round && state.round.live && document.visibilityState === 'visible') liveSync();
}, 8000);
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
