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
    blindWin: 4,  // blind wolf wins: wolf gets
    blindLoss: 0, // blind wolf loses: each opponent gets
  },
  dollarsPerPoint: 1,
  playOffLow: true,       // strokes relative to the lowest handicap
  useNet: true,           // decide holes on net (true) or gross (false)
  carryover: true,        // tied holes carry points to the next hole
  lastHolesRule: 'rotate',// leftover holes: 'rotate', or 'lowest' = last-place player is wolf
  wolfTees: 'last',       // wolf hits 'first' or 'last'
};
// Group sharing: a Firebase Realtime Database (free plan). Paste its URL here,
// e.g. https://wolf-golf-default-rtdb.firebaseio.com (no trailing slash). See README.
const FIREBASE_URL = 'https://wolf-app-b9ec9-default-rtdb.firebaseio.com';
// Players, photos, handicaps, courses and finished rounds live in one shared library
// that every copy of the app reads and writes, no group needed. Group codes are only
// for sharing a round live while it's played.
const LIBRARY = 'SHARED';
const lpath = (p) => `groups/${LIBRARY}${p ? '/' + p : ''}`;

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
// Player photo (or initials) from the directory, by player id or object.
function avatar(who, size = 32) {
  const p = typeof who === 'string' ? state.roster.find((x) => x.id === who) : who;
  const st = `width:${size}px;height:${size}px;--ico:${Math.round(size * 0.62)}px`;
  return p && p.photo
    ? `<img class="av" src="${esc(p.photo)}" alt="" style="${st}">`
    : `<span class="av av-none" style="${st}" aria-hidden="true">${ic('golf')}</span>`;
}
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
    courses: [], roster: [], round: null, history: [], lastSettings: null, settingsV: 3, libV: 1,
    sync: { group: '', name: '', pending: [], lastError: '' },
    shared: { results: [], pulledAt: null },
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if (!saved) return base;
    const s = { ...base, ...saved };
    // New defaults (Dec 2026): reset remembered settings once so new rounds use them.
    if ((saved.settingsV || 1) < 3) { s.lastSettings = null; s.settingsV = 3; }
    // Drop leftovers from the old GitHub-based sharing.
    s.sync = { ...base.sync, ...s.sync, pending: (s.sync.pending || []).filter((j) => j.path) };
    delete s.sync.token; delete s.sync.repo;
    if (s.round && s.round.live && !s.round.live.key) delete s.round.live;
    // Players, courses and results moved from each group to the shared library (Dec 2026).
    // Re-offer this phone's courses and photos, and send queued saves to the library.
    if (!saved.libV) {
      s.libV = 1;
      (s.courses || []).forEach((c) => { delete c.shared; });
      (s.roster || []).forEach((p) => { p.photoSynced = false; });
      s.libUpload = true; // finished rounds that never reached the old group log
      s.sync.pending.forEach((j) => { j.path = String(j.path).replace(/^groups\/[^/]+\/(players|courses|results)(?=\/|$)/, 'groups/SHARED/$1'); });
    }
    return s;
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
    return { id: p.id, ch, ph: Math.round(ch * (n / 18)) }; // full handicap (scaled for 9 holes)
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
  if (view === 'join') handleJoinLink();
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
    players: renderRoster, history: renderHistory, hist: renderHistoryDetail, rules: renderRules, sync: renderSync, join: renderSync,
    stats: renderStats, player: renderPlayer,
  };
  app.innerHTML = (views[ui.view] || renderHome)();
  // A flash message stays on its screen for a few seconds, even if it re-renders.
  if (ui.flash) {
    if (!ui.flashAt || ui.flashMsg !== ui.flash) { ui.flashAt = Date.now(); ui.flashView = ui.view; ui.flashMsg = ui.flash; }
    if (ui.flashView === ui.view && Date.now() - ui.flashAt < 6000) app.insertAdjacentHTML('afterbegin', `<div class="notice">${esc(ui.flash)}</div>`);
    else { ui.flash = null; ui.flashAt = 0; }
  }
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
      <p>Golf Betting Game</p>
    </header>
    ${resume}
    ${liveListCard()}
    <button class="btn ${r ? '' : 'primary'} big block" data-action="new-round">${ic('plus')} New round</button>
    <div class="grid2">
      <a class="btn tile" href="#courses">${ic('pin')}Courses</a>
      <a class="btn tile" href="#players">${ic('users')}Players</a>
      <a class="btn tile" href="#stats">${ic('trophy')}Stats</a>
      <a class="btn tile" href="#history">${ic('clock')}History</a>
      <a class="btn tile" href="#sync">${ic('link')}Group</a>
      <a class="btn tile" href="#rules">${ic('book')}How to play</a>
    </div>
    <p class="hint" style="text-align:center;margin-top:18px">${syncStatusLine()}</p>`;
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
        ${[...rosterChips].sort((a, b) => a.name.localeCompare(b.name)).map((p) => `<button class="chip" data-action="add-roster" data-id="${p.id}">${avatar(p, 20)} ${esc(p.name)} <span class="muted">${fmtIdx(p.index)}</span></button>`).join('')}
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
    <h4>Points (Each Player On The Winning Side)</h4>
    ${field('Wolf + Partner Win', 'points.teamWin')}
    ${field('Opponents Beat Wolf Team', 'points.oppWin')}
    ${field('Lone Wolf Wins', 'points.loneWin')}
    ${field('Lone Wolf Loses', 'points.loneLoss')}
    ${field('Blind Wolf Wins', 'points.blindWin')}
    ${field('Blind Wolf Loses', 'points.blindLoss')}
    <h4>Money</h4>
    ${field('$ Per Point', 'dollarsPerPoint', 0.25)}
    <div></div>
    <h4>Handicaps</h4>
    ${toggle('Play Off The Low Handicap', 'playOffLow')}
    ${toggle('Decide Holes On Net Scores', 'useNet')}
    <h4>Rules</h4>
    ${toggle('Tied Holes Carry Over (Next Hole Worth More)', 'carryover')}
    ${select('Leftover Holes (17 & 18 With Four Players)', 'lastHolesRule', [['rotate', 'Keep Rotating'], ['lowest', 'Player In Last Place Is The Wolf']])}
    ${select('Wolf Tees Off', 'wolfTees', [['last', 'Last'], ['first', 'First']])}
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
  // New players and changed handicaps go to the group now, not just at the end.
  savePlayers(state.roster.filter((p) => p.dirty && state.round.players.some((x) => x.id === p.id)));
  startLive(state.round); // share it live if this phone is in a group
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
      <div class="sname">${avatar(id, 26)}<div class="sname-t"><b>${name(id)}</b><span class="dots" title="handicap strokes">${dots}</span>${ptsTxt}
        <div class="sub"><span class="role">${label || '&nbsp;'}</span>${netTxt}</div></div></div>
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
    result = `<div class="big">Hole Halved (${h.wolfBest} – ${h.oppBest})</div>
      <p class="hint">${S.carryover ? `Points carry: next hole is worth ${h.carryAfter + 1}×.` : 'No points awarded.'}</p>`;
  } else {
    const side = h.result === 'wolf'
      ? (dec.type === 'partner' ? `${name(h.wolf)} & ${name(dec.partner)} Win` : `${dec.type === 'blind' ? 'Blind' : 'Lone'} Wolf ${name(h.wolf)} Wins`)
      : (dec.type === 'partner' ? 'Opponents Win' : `${dec.type === 'blind' ? 'Blind' : 'Lone'} Wolf ${name(h.wolf)} Loses`);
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
  // First name + last initial keeps the frozen name column narrow.
  const short = (id) => { const w = pname(r, id).trim().split(/\s+/); return esc(w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}` : w[0]); };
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

  const grossRows = r.order.map((id) => `<tr><td><span class="who-sm">${avatar(id, 22)}${short(id)}</span></td>${hs.map((h, k) => {
    const g = h.gross[id];
    const team = h.wolfTeam ? (h.wolfTeam.includes(id) ? 'tw' : 'to') : '';
    const st = h.strokes[id];
    const sup = st > 0 ? `<sup>${'•'.repeat(st)}</sup>` : st < 0 ? `<sup>+${-st}</sup>` : '';
    return `<td class="${team} ${interactive ? 'hl' : ''}" ${interactive ? `data-action="goto-play" data-k="${k}"` : ''}><span class="mk ${scoreClass(g, h.par)}">${g == null ? '' : g}</span>${sup}</td>`;
  }).join('')}<td class="tot">${C.thru[id] ? C.gross[id] : ''}</td></tr>`).join('');

  const ptsRows = r.order.map((id) => `<tr><td><span class="who-sm">${avatar(id, 22)}${short(id)}</span></td>${hs.map((h) =>
    `<td>${h.pts[id] ? `<span class="pts-pos">${h.pts[id]}</span>` : h.complete ? '<span class="muted">·</span>' : ''}</td>`).join('')}
    <td class="tot">${C.totals[id]}</td></tr>`).join('');

  return `<div class="tbl-wrap"><table class="card-tbl">${head}${parRow}${siRow}${wolfRow}
    <tr class="sep"><td colspan="${hs.length + 2}"></td></tr>${grossRows}
    <tr class="sep"><td colspan="${hs.length + 2}" class="sep-label">Points</td></tr>${ptsRows}</table></div>
    <p class="hint">Blue = wolf's side, grey = opponents. ○ birdie, ◎ eagle, □ bogey, ⧈ double+. • = stroke received. L = Lone Wolf, B = Blind Wolf.${interactive ? ' Tap a hole to edit it.' : ''}</p>`;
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
      <td class="l"><div class="who">${avatar(id, 28)}<div><b>${name(id)}</b><div class="hint">CH ${fmtIdx(hc.ch)} · gets ${hc.strokes}</div></div></div></td>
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
      <p class="hint">${r.live ? `${ic('check')} Shared live: anyone in the group can join from their home screen and enter scores.</p>
        <button class="btn block" data-action="share-code">${ic('share')} Invite someone to this round</button><p>` : unlocked() ? 'Not shared live.' : `<a href="#sync">Join or start a group</a> to let other phones join live.`}</p>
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
      <button class="btn icon ghost" data-action="delete-course" data-id="${c.id}" aria-label="Delete ${esc(c.name)}">${ic('x')}</button>
    </div>`).join('');
  return `${backBar('Courses')}
    <button class="btn primary big block" data-action="find-course">${ic('locate')} Find a course near me</button>
    <section class="card">${items || '<p class="hint">No saved courses yet. Find one by GPS or name to pull in its scorecard, or enter one by hand.</p>'}</section>
    <button class="btn block" data-action="new-course">${ic('edit')} Enter a scorecard by hand</button>
    <p class="hint">${fbReady() ? 'Saved courses are shared with everyone who uses the app.' : 'Courses are saved on this phone.'}</p>`;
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
  shareCourse(clean); // send to the group (now, or when there's signal)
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
   Shared library (players, photos, courses, results) for everyone, plus group codes for live rounds.
   Stored in a Firebase Realtime Database through its REST API (no sign-in).
   Each group lives under groups/<CODE>; anyone with the 6-letter code can read
   and write it. The database root can't be listed, so codes can't be browsed.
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
      state.roster.push({ id: slugify(name), name, index: '' });
    }
  });
  state.seeded = true;
  save();
}

// Re-render only when the user isn't typing, so the keyboard doesn't close on them.
function softRender(views) {
  if (views && !views.includes(ui.view)) return;
  const a = document.activeElement;
  if (a && app.contains(a) && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;
  render();
}

/* ---------- shared courses ---------- */
// Firebase keys can't contain . $ # [ ] / (e.g. odd tee colours in yardages); drop those.
function fbSafe(v) {
  if (Array.isArray(v)) return v.map(fbSafe);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k, x]) => !/[.$#[\]/]/.test(k) && x !== undefined).map(([k, x]) => [k, fbSafe(x)]));
  }
  return v;
}
const coursePending = (id) => state.sync.pending.some((j) => j.key === 'course:' + id);

function shareCourse(c) {
  if (!fbReady()) return;
  const { shared, isNew, warnings, ...body } = c;
  enqueue({ key: 'course:' + c.id, method: 'PUT', path: lpath(`courses/${c.id}`), body: { ...fbSafe(body), updatedAt: TS }, done: { course: c.id } });
}

function deleteCourse(id) {
  const c = state.courses.find((x) => x.id === id);
  if (!c) return;
  const everyone = fbReady() && c.shared;
  if (!confirm(`Delete ${c.name}${everyone ? ' for everyone' : ''}? Saved rounds keep their own copy.`)) return;
  state.courses = state.courses.filter((x) => x.id !== id);
  if (ui.draft && ui.draft.courseId === id) { ui.draft.courseId = state.courses[0] ? state.courses[0].id : ''; ui.draft.teeIdx = 0; }
  save();
  if (fbReady()) enqueue({ key: 'course:' + id, method: 'DELETE', path: lpath(`courses/${id}`) });
  ui.courseEdit = null;
  if (ui.view === 'courses') render(); else go('courses');
}

// Group courses replace this phone's copies. Courses only on this phone get uploaded.
function mergeSharedCourses(remote) {
  const ids = Object.keys(remote);
  ids.forEach((id) => {
    if (coursePending(id)) return; // this phone has a newer edit (or delete) on the way
    const { updatedAt, ...c } = remote[id];
    const course = { ...c, id, shared: true, tees: asList(c.tees), holes: asList(c.holes) };
    const i = state.courses.findIndex((x) => x.id === id);
    if (i >= 0) state.courses[i] = course; else state.courses.push(course);
  });
  // Deleted by someone else.
  state.courses = state.courses.filter((x) => !x.shared || ids.includes(x.id) || coursePending(x.id));
  state.courses.filter((x) => !x.shared && !coursePending(x.id)).forEach(shareCourse);
}
const asList = (x) => (Array.isArray(x) ? x.filter((v) => v != null) : x && typeof x === 'object' ? Object.values(x) : []);

function mergeSharedPlayers(rows) {
  rows.forEach((row) => {
    if (!row || !row.name) return;
    let p = state.roster.find((x) => x.id === row.id) || state.roster.find((x) => x.name.toLowerCase() === row.name.toLowerCase());
    const index = row.index === '' || row.index == null ? '' : num(row.index);
    if (!p) {
      state.roster.push({ id: row.id || uniquePlayerId(row.name), name: row.name, index, shared: true, sharedIndex: index, ...(row.photo ? { photo: row.photo, photoSynced: true } : {}) });
      return;
    }
    if (row.id && p.id !== row.id && !state.roster.some((x) => x.id === row.id)) p.id = row.id;
    p.shared = true;
    p.sharedIndex = index;
    if (!photoPending(p.id)) {
      if (row.photo) { p.photo = row.photo; p.photoSynced = true; }
      else if (p.photo && !p.photoSynced) savePhoto(p); // added on this phone before it was in the group
      else { delete p.photo; p.photoSynced = true; }
    }
    if (!p.dirty) { p.name = row.name; if (index !== '') p.index = index; }
  });
}

/* ---------- Firebase REST ---------- */
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L to misread
const fbReady = () => !!FIREBASE_URL;
const unlocked = () => !!(fbReady() && state.sync.group);
const gpath = (p) => `groups/${state.sync.group}${p ? '/' + p : ''}`;
const normCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const TS = { '.sv': 'timestamp' };

async function fb(path, { method = 'GET', body, query = '' } = {}) {
  let res;
  try {
    res = await fetch(`${FIREBASE_URL}/${path}.json${query}`, {
      method, cache: 'no-store',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const e = new Error('No connection. It will send when you’re back online.'); e.offline = true; throw e;
  }
  if (!res.ok) {
    const e = new Error(res.status === 401 || res.status === 403
      ? 'The database refused the request. Check its rules (see the README).'
      : `The database returned an error (${res.status}). It will retry.`);
    e.status = res.status; throw e;
  }
  return res.json();
}

// Firebase turns {0:…,1:…} into arrays and drops empty objects; undo that.
const asObj = (x) => (Array.isArray(x) ? Object.fromEntries(x.map((v, i) => [i, v]).filter(([, v]) => v != null)) : x && typeof x === 'object' ? x : {});

async function pullShared() {
  if (!fbReady()) return;
  try {
    const [players, results, courses] = await Promise.all([fb(lpath('players')), fb(lpath('results')), fb(lpath('courses'))]);
    if (unlocked()) { // the live-round group's name
      const meta = await fb(gpath('meta'));
      if (!meta) ui.groupGone = true; else state.sync.name = meta.name || '';
    }
    const ps = Object.entries(asObj(players)).map(([id, p]) => ({ id, ...p }));
    mergeSharedPlayers(ps);
    // Handicap history, oldest first.
    state.shared.hcp = Object.fromEntries(ps.map((p) => [p.id, Object.entries(asObj(p.history))
      .map(([k, h]) => ({ at: num(h.at) || num(k), index: h.index })).sort((a, b) => a.at - b.at)]));
    mergeSharedCourses(asObj(courses));
    // Players added or edited on this phone before it joined the group.
    savePlayers(state.roster.filter((p) => (!p.shared || p.dirty) && !playerPending(p.id)));
    // One row per player per saved round (the hole-by-hole detail stays in the database).
    state.shared.results = Object.values(asObj(results)).flatMap((r) => asList(r.players).map((p) => ({
      round_id: r.id, date: r.date, course: r.course, tee: r.tee, player_id: p.id, player: p.name, index: p.index,
      gross: p.gross, net: p.net, holes_played: p.holes_played, points: p.points, money: p.money,
      wolf_w: p.wolf_w, wolf_l: p.wolf_l, wolf_t: p.wolf_t,
    }))).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    state.shared.pulledAt = new Date().toISOString();
    save();
    softRender(['players', 'setup', 'home', 'sync', 'stats', 'player']);
  } catch { /* offline: keep what we have */ }
}

/* ---------- upload queue (survives app restarts and dead zones) ----------
   Each job is one REST write: { method, path, body, key?, live?, op?, done? }. */
function enqueue(job) {
  if (job.key) state.sync.pending = state.sync.pending.filter((j) => j.key !== job.key);
  state.sync.pending.push(job);
  save();
  flushQueue();
}

let flushing = false;
async function flushQueue() {
  if (flushing || !fbReady() || !state.sync.pending.length) return;
  flushing = true;
  try {
    while (state.sync.pending.length) {
      const job = state.sync.pending[0];
      try {
        await fb(job.path, { method: job.method, body: job.body });
      } catch (e) {
        state.sync.lastError = e.message;
        save();
        if (e.offline || !e.status || e.status >= 500) break; // try again later
        if (state.sync.pending[0] === job) state.sync.pending.shift(); // rejected for good: drop it
        continue;
      }
      if (state.sync.pending[0] === job) state.sync.pending.shift();
      state.sync.lastError = '';
      jobDone(job);
      save();
    }
  } finally {
    flushing = false;
    softRender(['sync', 'players', 'player', 'stats', 'hist', 'history', 'home', ...ROUND_VIEWS]);
  }
}

function jobDone(job) {
  if (job.op && liveMirror && liveMirror.key === job.live && liveMirror.doc) applyOp(liveMirror.doc.round || (liveMirror.doc.round = {}), job.op);
  if (!job.done) return;
  if (job.done.players) state.roster.forEach((p) => {
    if (!job.done.players.includes(p.id)) return;
    p.shared = true;
    if (job.done.indexes && p.id in job.done.indexes) p.sharedIndex = job.done.indexes[p.id];
    if (!playerPending(p.id)) p.dirty = false;
  });
  if (job.done.photo) { const p = state.roster.find((x) => x.id === job.done.photo); if (p) p.photoSynced = true; }
  if (job.done.course) { const c = state.courses.find((x) => x.id === job.done.course); if (c) c.shared = true; }
  if (job.done.round) {
    const r = state.history.find((x) => x.id === job.done.round);
    if (r) r.syncedAt = new Date().toISOString();
  }
}

/* ---------- groups ---------- */
function newCode() {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(b, (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
}
const inviteLink = (code, key) => `${location.origin}${location.pathname}#join/${code}${key ? '/' + key : ''}`;

const myLiveKey = () => (state.round && state.round.live ? state.round.live.key : '');
const inviteText = (code, key) => `Join our Wolf golf ${key ? 'round' : 'group'}: ${inviteLink(code, key)}\n(Group code ${code})`;

// Field-level paths, so a player's handicap history underneath is never overwritten.
// A changed handicap index also adds an entry to players/<id>/history.
function rosterUpload(players) {
  const body = {};
  const now = Date.now();
  players.filter((p) => p.name.trim()).forEach((p) => {
    body[`${p.id}/name`] = p.name.trim();
    body[`${p.id}/index`] = p.index ?? '';
    body[`${p.id}/updatedAt`] = TS;
    if (p.index !== '' && p.index != null && p.index !== p.sharedIndex) body[`${p.id}/history/${now}`] = { index: p.index, at: TS };
  });
  return body;
}
const sentIndexes = (players) => Object.fromEntries(players.map((p) => [p.id, p.index ?? '']));

// Save one player (new, renamed or new handicap) to the group right away.
function savePlayer(p) {
  if (!fbReady() || !p || !p.name.trim()) return;
  enqueue({ key: 'player:' + p.id, method: 'PATCH', path: lpath('players'), body: rosterUpload([p]), done: { players: [p.id], indexes: sentIndexes([p]) } });
}
function savePlayers(ps) {
  ps = ps.filter((p) => p.name.trim());
  if (!fbReady() || !ps.length) return;
  enqueue({ method: 'PATCH', path: lpath('players'), body: rosterUpload(ps), done: { players: ps.map((p) => p.id), indexes: sentIndexes(ps) } });
}
/* ---------- player photos ----------
   Shrunk on the phone to a 160px square JPEG (about 5–10 KB) and stored in the
   group at players/<id>/photo, separate from the name/index so it's sent once. */
function shrinkPhoto(file, size = 160) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      const cv = document.createElement('canvas');
      cv.width = cv.height = size;
      cv.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file couldn’t be read as a picture.')); };
    img.src = url;
  });
}

async function setPhoto(id, file) {
  const p = state.roster.find((x) => x.id === id);
  const msg = document.getElementById('photo-msg');
  if (!p || !file) return;
  try { p.photo = await shrinkPhoto(file); p.photoSynced = false; }
  catch (e) { if (msg) msg.textContent = e.message; return; }
  save();
  savePhoto(p);
  render();
}

function savePhoto(p) {
  if (!fbReady()) return;
  enqueue({ key: 'photo:' + p.id, method: 'PUT', path: lpath(`players/${p.id}/photo`), body: p.photo || null, done: { photo: p.id } });
}
const photoPending = (id) => state.sync.pending.some((j) => j.key === 'photo:' + id);

const playerPending = (id) => state.sync.pending.some((j) => j.done && j.done.players && j.done.players.includes(id));

async function createGroup(form) {
  const msg = document.getElementById('group-msg');
  const name = form.elements.name.value.trim().slice(0, 40);
  msg.innerHTML = '<span class="spinner"></span>&nbsp; Creating…';
  try {
    let code;
    for (let i = 0; i < 5 && !code; i++) {
      const c = newCode();
      if (!(await fb(`groups/${c}/meta`))) code = c;
    }
    await fb(`groups/${code}/meta`, { method: 'PUT', body: { name: name || 'Wolf group', createdAt: TS } });
    joinedGroup(code, name || 'Wolf group', true);
  } catch (e) {
    msg.textContent = e.offline ? 'No connection. Try again when you have signal.' : e.message;
  }
}

async function joinGroup(code, opts = {}) {
  const msg = document.getElementById('group-msg');
  code = normCode(code);
  if (code.length !== 6) { if (msg) msg.textContent = 'Codes are 6 letters and numbers.'; return; }
  if (msg) msg.innerHTML = '<span class="spinner"></span>&nbsp; Joining…';
  let meta;
  try { meta = await fb(`groups/${code}/meta`); }
  catch (e) { if (msg) msg.textContent = e.offline ? 'No connection. Try again when you have signal.' : e.message; return; }
  if (!meta) { if (msg) msg.textContent = `No group with code ${code}. Check it and try again.`; return; }
  joinedGroup(code, meta.name || '', false, opts);
}

function joinedGroup(code, name, created, opts = {}) {
  if (state.round && state.round.live) stopLive(state.round);
  state.sync.group = code;
  state.sync.name = name;
  state.sync.lastError = '';
  ui.groupGone = false;
  ui.justCreated = created;
  save();
  ui.flash = created ? `Group created. Share code ${code} with the others.` : `Joined ${name || 'the group'}.`;
  if (opts.quiet) ui.flash = null;
  pullShared(); flushQueue();
  if (opts.fromLink) { linkInto(opts.key); return; }
  if (opts.quiet) { refreshLiveList(true); softRender(['home', 'players', 'sync', 'courses', 'stats']); return; }
  refreshLiveList(true);
  go('sync');
}

// Invite links: #join/<CODE> joins the group; #join/<CODE>/<round> also joins that live round.
function handleJoinLink() {
  const [, rawCode, key] = location.hash.slice(1).split('/');
  const code = normCode(rawCode);
  if (!fbReady() || code.length !== 6 || ui.joinHandled === location.hash) return;
  ui.joinHandled = location.hash;
  if (state.sync.group === code) { linkInto(key); return; }
  if (state.sync.group && !confirm(`Switch from group ${state.sync.group} to ${code}?`)) { go('home'); return; }
  joinGroup(code, { fromLink: true, key });
}

// After following a link: open the round it names, or the only round in progress.
async function linkInto(key) {
  if (!key) {
    await refreshLiveList(true);
    const list = ui.liveList || [];
    if (list.length === 1 && !state.round) key = list[0].key;
  }
  if (key) await joinLive(key);
  if (ui.view === 'join') go('home');
}

/* ---------- live rounds ----------
   A round in progress is shared at groups/<CODE>/live/<date>_<id>. Every edit is
   written to its own cell (e.g. holes/3/scores/nick-harris), so two phones
   entering different scores at once never overwrite each other. Phones listen
   with a server-sent event stream, so changes show up within a second or two. */
const LIVE_FIELDS = ['id', 'date', 'course', 'holeIdxs', 'players', 'order', 'settings', 'holes'];
const liveKey = (r) => `${localDate(r.date)}_${r.id}`;
const liveRoundData = (r) => Object.fromEntries(LIVE_FIELDS.map((k) => [k, clone(r[k] ?? null)]));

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

function liveOp(path, value) {
  const r = state.round;
  if (!r || !r.live || !unlocked()) return;
  const op = { p: path.map(String), v: value === undefined ? null : clone(value) };
  enqueue({
    method: 'PATCH', path: gpath(`live/${r.live.key}`), live: r.live.key, op,
    body: { [`round/${op.p.join('/')}`]: op.v, updatedAt: TS },
  });
}

// The round as the server has it (kept up to date by the stream).
let liveMirror = null; // { key, doc, es, connected }

function setAt(root, path, data) {
  const ks = path.split('/').filter(Boolean);
  if (!ks.length) return data;
  root = root && typeof root === 'object' ? root : {};
  let x = root;
  for (let i = 0; i < ks.length - 1; i++) {
    if (x[ks[i]] == null || typeof x[ks[i]] !== 'object') x[ks[i]] = {};
    x = x[ks[i]];
  }
  if (data === null) delete x[ks[ks.length - 1]]; else x[ks[ks.length - 1]] = data;
  return root;
}

function normalizeRound(r) {
  r.holes = asObj(r.holes);
  Object.values(r.holes).forEach((h) => { h.scores = asObj(h.scores); if (h.decision === undefined) h.decision = null; });
  r.settings = withDefaults(r.settings);
  return r;
}

function openLive(r) {
  closeLive();
  if (!r || !r.live || !unlocked()) return;
  const key = r.live.key;
  const m = { key, doc: undefined, connected: false };
  liveMirror = m;
  const es = new EventSource(`${FIREBASE_URL}/${gpath(`live/${key}`)}.json`);
  m.es = es;
  es.onopen = () => { m.connected = true; softRender(ROUND_VIEWS); };
  es.onerror = () => { m.connected = false; softRender(ROUND_VIEWS); }; // the browser reconnects by itself
  const onEvent = (kind) => (ev) => {
    if (liveMirror !== m) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    m.connected = true;
    if (kind === 'put') m.doc = setAt(m.doc, msg.path, msg.data);
    else Object.entries(msg.data || {}).forEach(([k, v]) => { m.doc = setAt(m.doc, `${msg.path}/${k}`, v); });
    onRemote(m);
  };
  es.addEventListener('put', onEvent('put'));
  es.addEventListener('patch', onEvent('patch'));
  es.addEventListener('cancel', () => { m.connected = false; softRender(ROUND_VIEWS); });
}

function closeLive() {
  if (liveMirror && liveMirror.es) liveMirror.es.close();
  liveMirror = null;
}

function onRemote(m) {
  const r = state.round;
  if (!r || !r.live || r.live.key !== m.key) return;
  const doc = m.doc;
  const mine = state.sync.pending.filter((j) => j.live === m.key);
  if (doc == null) { if (!mine.length) liveStopped(r); return; }
  if (doc.status && doc.status !== 'live') { liveEnded(r, doc); return; }
  if (!doc.round) return;
  // Take the server's copy, then re-apply this phone's edits that haven't been sent yet.
  LIVE_FIELDS.forEach((k) => { if (doc.round[k] !== undefined) r[k] = clone(doc.round[k]); });
  mine.forEach((j) => j.op && applyOp(r, j.op));
  normalizeRound(r);
  if (r.current >= r.holeIdxs.length) r.current = r.holeIdxs.length - 1;
  save();
  softRender(ROUND_VIEWS);
}

// Another phone finished or discarded the round.
function liveEnded(r, doc) {
  if (state.round !== r) return;
  closeLive();
  if (doc.round) LIVE_FIELDS.forEach((k) => { if (doc.round[k] !== undefined) r[k] = clone(doc.round[k]); });
  normalizeRound(r);
  delete r.live;
  state.sync.pending = state.sync.pending.filter((j) => !j.live || j.live !== liveKey(r));
  state.round = null;
  if (doc.status === 'finished') {
    r.finishedAt = new Date(doc.updatedAt || Date.now()).toISOString();
    r.syncedAt = r.finishedAt;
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

// The live round was deleted: keep playing on this phone, just stop sharing.
function liveStopped(r) {
  stopLive(r);
  ui.flash = 'Live sharing stopped for this round. Scores on this phone are kept.';
  softRender(ROUND_VIEWS);
}

function stopLive(r) {
  closeLive();
  if (r.live) state.sync.pending = state.sync.pending.filter((j) => j.live !== r.live.key);
  delete r.live;
  save();
}

function startLive(r) {
  if (!unlocked()) return;
  r.live = { key: liveKey(r) };
  enqueue({ method: 'PUT', path: gpath(`live/${r.live.key}`), live: r.live.key, body: { status: 'live', updatedAt: TS, round: liveRoundData(r) } });
  openLive(r);
}

function endLive(r, status) {
  const key = r.live.key;
  closeLive();
  enqueue({ method: 'PATCH', path: gpath(`live/${key}`), body: { status, updatedAt: TS } });
  delete r.live;
}

async function refreshLiveList(force) {
  if (!unlocked()) { ui.liveList = []; return; }
  if (!force && ui.liveAt && Date.now() - ui.liveAt < 20000) return;
  ui.liveAt = Date.now();
  try {
    const since = localDate(Date.now() - 86400000);
    const all = await fb(gpath('live'), { query: `?orderBy=${encodeURIComponent('"$key"')}&startAt=${encodeURIComponent(`"${since}"`)}` });
    ui.liveList = Object.entries(all || {}).map(([key, d]) => ({ ...d, key }))
      .filter((d) => d.status === 'live' && d.round && Date.now() - num(d.updatedAt) < 12 * 3600000 && !(state.round && state.round.id === d.round.id));
  } catch { /* offline */ }
  softRender(['home']);
}

async function joinLive(key) {
  if (state.round && state.round.live && state.round.live.key === key) { go('play'); return; } // already in it
  if (state.round && !confirm('Leave the round on this phone and join this one instead?')) return;
  let doc;
  try { doc = await fb(gpath(`live/${key}`)); } catch { alert('No connection. Try again when you have signal.'); return; }
  if (!doc || doc.status !== 'live' || !doc.round) { alert('That round has ended.'); refreshLiveList(true); return; }
  if (state.round && state.round.live) stopLive(state.round);
  const r = normalizeRound({ ...clone(doc.round), current: 0, live: { key, joined: true } });
  const C = computeRound(r);
  const open = C.holes.findIndex((h) => !h.complete);
  r.current = open < 0 ? C.holes.length - 1 : open;
  state.round = r;
  ui.liveList = (ui.liveList || []).filter((d) => d.key !== key);
  save();
  openLive(r);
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
      const r = normalizeRound(clone(d.round));
      const names = (r.order || []).map((id) => pname(r, id)).join(', ');
      const done = Object.values(r.holes).filter((h) => h.decision && r.order.every((id) => h.scores[id] != null)).length;
      return `<div class="list-item">
        <div class="grow"><b>${esc(r.course.name)}</b><div class="sub">${esc(names)} · ${done}/${r.holeIdxs.length} holes</div></div>
        <button class="btn primary sm" data-action="join-live" data-key="${esc(d.key)}">Join</button>
      </div>`;
    }).join('')}
  </section>`;
}

function liveBadge(r) {
  if (!r.live) return '';
  const waiting = state.sync.pending.some((j) => j.live === r.live.key);
  const off = !navigator.onLine || (state.sync.lastError && waiting) || (liveMirror && !liveMirror.connected && liveMirror.doc !== undefined);
  const txt = off ? 'Offline · will sync' : waiting ? 'Syncing…' : 'Live · synced';
  return `<div class="live-line ${off ? 'warn' : ''}"><span class="dot"></span>${txt}</div>`;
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
    id: r.id, date, course: r.course.name, tee: r.course.tee.name, rating: r.course.tee.rating, slope: r.course.tee.slope,
    holes_played: C.holes.filter((h) => h.complete).length, dollars_per_point: num(C.S.dollarsPerPoint), players, holes,
    savedAt: TS,
  };
}

// Save a finished round to the shared results, and the players' current handicaps with it.
function queueRound(r) {
  if (!fbReady()) return;
  const ids = r.players.map((p) => p.id);
  enqueue({ key: 'round:' + r.id, method: 'PUT', path: lpath(`results/${r.id}`), body: buildRoundPayload(r), done: { round: r.id } });
  const ps = state.roster.filter((p) => ids.includes(p.id));
  if (ps.length) enqueue({ method: 'PATCH', path: lpath('players'), body: rosterUpload(ps), done: { players: ps.map((p) => p.id) } });
}

function playerStats(p) {
  const rows = state.shared.results.filter((x) => x.player_id === p.id || String(x.player || '').toLowerCase() === p.name.toLowerCase());
  if (!rows.length) return '';
  const money = rows.reduce((a, x) => a + num(x.money), 0);
  const last = rows.map((x) => x.date).sort().pop();
  return `${plural(rows.length, 'round')} · <span class="${money > 0.004 ? 'money-pos' : money < -0.004 ? 'money-neg' : ''}">${fmtMoney(money)}</span> · last ${esc(last)}`;
}

function syncStatusLine() {
  if (!fbReady()) return 'Sharing isn’t set up in this copy of the app.';
  const n = state.sync.pending.length;
  const wait = n ? ` · ${plural(n, 'change')} waiting to send` : '';
  if (!unlocked()) return `Players, courses and stats are shared with everyone${wait}. <a href="#sync">Join a group</a> to share rounds live.`;
  return `Live rounds: group <b>${esc(state.sync.group)}</b>${state.sync.name ? ` · ${esc(state.sync.name)}` : ''}${wait} · <a href="#sync">Details</a>`;
}

/* ---------------- player directory ---------------- */
function renderRoster() {
  const list = [...state.roster].sort((a, b) => a.name.localeCompare(b.name));
  const items = list.map((p) => {
    const stats = playerStats(p);
    const sending = fbReady() && playerPending(p.id);
    return `
    <div class="list-item dir-row">
      <a href="#player/${esc(p.id)}" class="who grow dir-name" style="color:inherit;text-decoration:none">${avatar(p, 40)}<div style="min-width:0">
        <b>${esc(p.name)}</b>
        <div class="sub">${stats || (p.shared ? 'No rounds yet' : fbReady() ? 'Saving…' : 'On this phone only')}${sending && p.shared ? ' · saving…' : ''}</div>
      </div></a>
      <div class="idx-col"><input type="number" inputmode="decimal" step="0.1" placeholder="—" value="${esc(p.index)}" data-roster="${p.id}:index" aria-label="Handicap index for ${esc(p.name)}"></div>
    </div>`;
  }).join('');
  const pulled = state.shared.pulledAt ? `Updated ${new Date(state.shared.pulledAt).toLocaleString()}.` : '';
  return `${backBar('Players', 'home', fbReady() ? `<button class="btn sm" data-action="refresh-shared" aria-label="Refresh">${ic('refresh')} Refresh</button>` : '')}
    <div class="notice">${syncStatusLine()}</div>
    <section class="card">
      <div class="row hint"><span class="spacer">Name · tap for photo and stats</span><span style="width:80px">Index</span></div>
      ${items || '<p class="hint">No players yet.</p>'}
    </section>
    <button class="btn block" data-action="add-roster-new">${ic('plus')} Add player</button>
    <p class="hint">${fbReady() ? 'New players, names, handicaps and photos save for everyone who uses the app as soon as you make them.' : ''} ${pulled}</p>`;
}

/* ---------------- stats ---------------- */
function statsFor(rows) {
  const full = rows.filter((x) => num(x.holes_played) >= 18 && x.gross != null);
  const avg = (k) => (full.length ? (full.reduce((a, x) => a + num(x[k]), 0) / full.length).toFixed(1) : '—');
  const sum = (k) => rows.reduce((a, x) => a + num(x[k]), 0);
  return {
    rounds: rows.length, money: sum('money'), points: sum('points'), avgGross: avg('gross'), avgNet: avg('net'),
    w: sum('wolf_w'), l: sum('wolf_l'), t: sum('wolf_t'), best: full.length ? Math.min(...full.map((x) => num(x.gross))) : null,
  };
}
const moneyCls = (v) => (v > 0.004 ? 'money-pos' : v < -0.004 ? 'money-neg' : '');
const rowsFor = (p) => state.shared.results.filter((x) => x.player_id === p.id || String(x.player || '').toLowerCase() === p.name.toLowerCase());

function renderStats() {
  if (!fbReady()) {
    return `${backBar('Stats')}<section class="card"><p>Stats need the shared database, which isn’t set up in this copy of the app.</p>
      <a class="btn primary block" href="#sync">Join or start a group</a></section>`;
  }
  const rows = state.roster.map((p) => ({ p, s: statsFor(rowsFor(p)) })).filter((x) => x.s.rounds)
    .sort((a, b) => b.s.money - a.s.money || a.p.name.localeCompare(b.p.name));
  const rounds = new Set(state.shared.results.map((x) => x.round_id)).size;
  const recent = [...new Map(state.shared.results.map((x) => [x.round_id, x])).values()].slice(0, 10);
  return `${backBar('Stats', 'home', `<button class="btn sm" data-action="refresh-shared" aria-label="Refresh">${ic('refresh')} Refresh</button>`)}
    <section class="card">
      <div class="eyebrow">All players · ${plural(rounds, 'round')}</div>
      ${rows.length ? `<table class="stats">
        <thead><tr><th>Player</th><th>Rds</th><th>Avg net</th><th>Wolf</th><th>$</th></tr></thead>
        <tbody>${rows.map(({ p, s }) => `<tr data-action="go" data-to="player/${esc(p.id)}">
          <td><div class="who">${avatar(p, 30)}<div><b>${esc(p.name)}</b><div class="sub">Index ${fmtIdx(p.index)}</div></div></div></td><td>${s.rounds}</td><td>${s.avgNet}</td>
          <td>${s.w}-${s.l}${s.t ? '-' + s.t : ''}</td><td class="${moneyCls(s.money)}"><b>${fmtMoney(s.money)}</b></td></tr>`).join('')}</tbody>
      </table><p class="hint">Averages use 18-hole rounds. Wolf is won-lost(-tied) on holes as wolf. Tap a player for details.</p>`
      : '<p class="hint">No rounds saved yet. Finished rounds appear here for everyone.</p>'}
    </section>
    ${recent.length ? `<section class="card"><h3>Recent rounds</h3>${recent.map((x) => {
      const ps = state.shared.results.filter((y) => y.round_id === x.round_id).sort((a, b) => num(b.money) - num(a.money));
      return `<div class="list-item"><div class="grow"><b>${esc(x.course)}</b><div class="sub">${esc(x.date)} · ${ps.map((y) => `${esc(y.player)} <span class="${moneyCls(num(y.money))}">${fmtMoney(num(y.money))}</span>`).join(', ')}</div></div></div>`;
    }).join('')}</section>` : ''}`;
}

function renderPlayer() {
  const p = state.roster.find((x) => x.id === ui.arg);
  if (!p) return `${backBar('Player', 'players')}<p class="hint">Player not found.</p>`;
  const rows = rowsFor(p);
  const s = statsFor(rows);
  const hist = (state.shared.hcp && state.shared.hcp[p.id]) || [];
  const sending = fbReady() && playerPending(p.id);
  return `${backBar(p.name, 'players')}
    <section class="card center">
      <label class="photo-pick" aria-label="Change photo">${avatar(p, 112)}
        <input type="file" accept="image/*" data-photo="${esc(p.id)}" hidden>
        <span class="photo-btn">${ic('edit')}</span></label>
      <div class="row wrap" style="justify-content:center;margin-top:8px">
        <label class="btn sm">${ic('plus')} ${p.photo ? 'Change photo' : 'Add photo'}<input type="file" accept="image/*" data-photo="${esc(p.id)}" hidden></label>
        ${p.photo ? `<button class="btn sm ghost" data-action="remove-photo" data-id="${esc(p.id)}">Remove</button>` : ''}
      </div>
      <p id="photo-msg" class="hint"></p>
    </section>
    <section class="card">
      <label class="f"><span>Name</span><input type="text" value="${esc(p.name)}" data-roster="${p.id}:name"></label>
      <label class="f"><span>Handicap index</span><input type="number" inputmode="decimal" step="0.1" placeholder="—" value="${esc(p.index)}" data-roster="${p.id}:index"></label>
      <p class="hint">${!fbReady() ? 'Saved on this phone.' : sending || !p.shared ? 'Saving…' : `${ic('check')} Saved for everyone.`}</p>
    </section>
    ${s.rounds ? `<section class="card"><h3>Record</h3>
      <div class="statgrid">
        <div><b class="${moneyCls(s.money)}">${fmtMoney(s.money)}</b><span>Won/lost</span></div>
        <div><b>${s.rounds}</b><span>Rounds</span></div>
        <div><b>${s.points}</b><span>Points</span></div>
        <div><b>${s.avgGross}</b><span>Avg gross</span></div>
        <div><b>${s.avgNet}</b><span>Avg net</span></div>
        <div><b>${s.w}-${s.l}${s.t ? '-' + s.t : ''}</b><span>As wolf</span></div>
      </div></section>` : ''}
    ${hist.length ? `<section class="card"><h3>Handicap history</h3>
      ${hist.slice(-12).reverse().map((h, i, a) => {
        const prev = a[i + 1];
        const d = prev && h.index !== '' && prev.index !== '' ? num(h.index) - num(prev.index) : 0;
        return `<div class="list-item"><div class="grow">${new Date(h.at).toLocaleDateString()}</div>
          <b>${fmtIdx(h.index)}</b>${d ? `<span class="sub" style="width:44px;text-align:right">${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(1)}</span>` : '<span style="width:44px"></span>'}</div>`;
      }).join('')}</section>` : ''}
    ${rows.length ? `<section class="card"><h3>Rounds</h3>
      <table class="stats"><thead><tr><th>Date</th><th>Course</th><th>Gross</th><th>Net</th><th>Pts</th><th>$</th></tr></thead>
      <tbody>${rows.slice(0, 30).map((x) => `<tr><td>${esc(String(x.date).slice(5))}</td><td>${esc(x.course)}${num(x.holes_played) < 18 ? ` <span class="sub">(${x.holes_played})</span>` : ''}</td>
        <td>${x.gross ?? '—'}</td><td>${x.net ?? '—'}</td><td>${x.points ?? 0}</td><td class="${moneyCls(num(x.money))}">${fmtMoney(num(x.money))}</td></tr>`).join('')}</tbody></table>
    </section>` : `<p class="hint">No rounds yet.</p>`}
    ${p.shared ? '' : `<button class="btn danger block" data-action="delete-roster" data-id="${p.id}">Remove from this phone</button>`}`;
}

/* ---------------- group screen ---------------- */
function renderSync() {
  const prefill = ui.view === 'join' ? normCode(ui.arg) : '';
  if (!fbReady()) {
    return `${backBar('Group')}<section class="card"><h3>Not set up</h3>
      <p>Group sharing needs a database address in <code>app.js</code> (<code>FIREBASE_URL</code>). See the README.</p></section>`;
  }
  const n = state.sync.pending.length;
  if (unlocked() && !(prefill && prefill !== state.sync.group)) {
    const code = state.sync.group;
    return `${backBar('Group')}
      <section class="card center">
        <div class="eyebrow">${esc(state.sync.name || 'Your group')}</div>
        <div class="group-code">${esc(code)}</div>
        <p class="hint">Anyone with the link or code can join, see scores and enter them.</p>
        <p class="invite-link">${esc(inviteLink(code, myLiveKey()))}</p>
        <div class="row wrap" style="justify-content:center">
          <button class="btn primary" data-action="share-code">${ic('share')} Invite</button>
          <button class="btn" data-action="copy-code">${ic('card')} Copy link</button>
        </div>
      </section>
      ${ui.groupGone ? '<div class="notice warn">This group no longer exists on the server. Leave it and start or join another.</div>' : ''}
      <section class="card">
        <p>Rounds started on this phone are shared live with the group: anyone in it sees scores as they're entered and can join from their home screen to help keep score.</p>
        ${n ? `<div class="notice">${plural(n, 'change')} waiting to send.${state.sync.lastError ? ` ${esc(state.sync.lastError)}` : ''}</div>
          <button class="btn block" data-action="flush">${ic('share')} Send now</button>` : '<p class="hint">Everything is sent.</p>'}
        <button class="btn danger" data-action="leave-group">Leave group</button>
      </section>`;
  }
  return `${backBar('Group')}
    <div id="group-msg" class="hint center" style="min-height:1.4em"></div>
    <section class="card">
      <h3>Join a group</h3>
      <p>Enter the code the organizer shared.</p>
      <form data-form="join" autocomplete="off">
        <label class="f"><span>Group code</span>
          <input type="text" name="code" value="${esc(prefill)}" maxlength="8" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" class="code-input" placeholder="ABC123"></label>
        <button class="btn primary big block" type="submit">${ic('check')} Join</button>
      </form>
    </section>
    <section class="card">
      <h3>Start a group</h3>
      <p>Get a 6-letter code to share so others can follow and score your rounds live. Players, courses and stats are shared with everyone either way.</p>
      <form data-form="create" autocomplete="off">
        <label class="f"><span>Group name (optional)</span><input type="text" name="name" maxlength="40" placeholder="Saturday Wolf"></label>
        <button class="btn block" type="submit">${ic('plus')} Create group</button>
      </form>
    </section>`;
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
    ? `${ic('check')} Finished and saved by another phone.`
    : r.syncedAt
    ? `${ic('check')} Saved for everyone ${new Date(r.syncedAt).toLocaleString()}`
    : pending
      ? `Waiting to upload${state.sync.lastError ? `: ${esc(state.sync.lastError)}` : '…'}`
      : 'Not saved for everyone yet.';
  return `${backBar(new Date(r.date).toLocaleDateString(), 'history', `<button class="btn sm" data-action="share" data-id="${r.id}">${ic('share')} Share</button>`)}
    <div class="notice row wrap"><span class="spacer">${status}</span>
      ${fbReady() && !pending ? `<button class="btn sm" data-action="resend-round" data-id="${r.id}">${r.syncedAt ? 'Re-send' : 'Upload'}</button>` : ''}</div>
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
      <li>The wolf tees off last by default (or first, if your group prefers) and watches each drive. Right after a player hits, the wolf can pick them as a partner. Once the next player tees off, that player can't be picked.</li>
      <li>If the wolf passes on everyone, they play <b>Lone Wolf</b>, one against the rest.</li>
      <li>A <b>Blind Wolf</b> is declared before anyone tees off, for bigger stakes.</li>
      <li>Each side counts its best (net) ball. The lower score wins the hole; equal scores halve it.</li>
    </ul>
    <h3>Points <small>(the defaults; change them in settings)</small></h3>
    <ul>
      <li>Wolf + Partner Win: <b>${P.teamWin}</b> each. Opponents Win: <b>${P.oppWin}</b> each.</li>
      <li>Lone Wolf Wins: <b>${P.loneWin}</b>. Lone Wolf Loses: <b>${P.loneLoss}</b> to each opponent.</li>
      <li>Blind Wolf Wins: <b>${P.blindWin}</b>. Blind Wolf Loses: <b>${P.blindLoss}</b> to each opponent.</li>
    </ul>
    <h3>The final holes</h3>
    <p>With four players, 16 holes rotate evenly. By default the wolf <b>keeps rotating</b> on 17 and 18. Your group can instead make the player in <b>last place</b> the wolf on those holes so they can catch up (Settings → Leftover Holes). You can always change the wolf on a hole in “Hole options”.</p>
    <h3>Handicaps</h3>
    <p>The app works out each player's course handicap (index × slope ÷ 113 + rating − par) and by default plays everyone off the low handicap: the best player gets no strokes and everyone else gets the difference. Strokes go on holes by stroke index; the dots show where.</p>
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
    if (r.live) endLive(r, 'finished'); // tells the other phones, after any last edits
    state.history.unshift(r);
    state.round = null;
    save();
    queueRound(r); // uploads now (or as soon as there's signal)
    go('hist/' + r.id);
  },
  'abandon-round': () => {
    const r = state.round;
    if (!confirm(r.live ? 'Discard this round for everyone in it? This cannot be undone.' : 'Discard this round? This cannot be undone.')) return;
    if (r.live) endLive(r, 'abandoned');
    state.round = null; save(); go('home');
  },
  'join-live': (d) => joinLive(d.key),
  'refresh-live': () => refreshLiveList(true),
  'leave-group': () => {
    if (!confirm('Leave this group? You can rejoin any time with the code.')) return;
    if (state.round && state.round.live) stopLive(state.round);
    // Only the live-round group is left; players, courses and results stay shared.
    state.sync.pending = state.sync.pending.filter((j) => !String(j.path).startsWith(`groups/${state.sync.group}/`));
    state.sync.group = ''; state.sync.name = ''; state.sync.lastError = '';
    ui.liveList = [];
    save(); go('sync');
  },
  'share-code': async () => {
    const code = state.sync.group;
    const text = inviteText(code, myLiveKey());
    try {
      if (navigator.share) { await navigator.share({ title: 'Wolf group', text }); return; }
      await navigator.clipboard.writeText(text); alert('Invite copied.');
    } catch (e) { if (!e || e.name !== 'AbortError') prompt('Copy the invite:', text); }
  },
  'copy-code': async () => {
    const link = inviteLink(state.sync.group, myLiveKey());
    try { await navigator.clipboard.writeText(link); alert('Link copied. Anyone who opens it joins the group' + (myLiveKey() ? ' and this round.' : '.')); } catch { prompt('Copy the link:', link); }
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
  'delete-course': (d) => deleteCourse(d.id || ui.courseEdit.id),

  'remove-photo': (d) => {
    const p = state.roster.find((x) => x.id === d.id);
    if (!p || !confirm('Remove this photo' + (fbReady() ? ' for everyone?' : '?'))) return;
    delete p.photo; save(); savePhoto(p); render();
  },
  'delete-roster': (d) => {
    if (!confirm('Remove this player from this phone?')) return;
    state.roster = state.roster.filter((p) => p.id !== d.id); save(); go('players');
  },
  'add-roster-new': () => {
    const name = (prompt('Name of the new player') || '').trim();
    if (!name) return;
    if (state.roster.some((p) => p.name.toLowerCase() === name.toLowerCase())) { alert(`${name} is already in the list.`); return; }
    const p = { id: uniquePlayerId(name), name, index: '', dirty: true };
    state.roster.push(p); save();
    savePlayer(p);
    go('player/' + p.id);
  },
  'refresh-shared': () => pullShared(),
  flush: () => flushQueue(),
  'resend-round': (d) => {
    const r = state.history.find((x) => x.id === d.id);
    if (r) { queueRound(r); render(); }
  },
  'delete-history': (d) => {
    const r = state.history.find((x) => x.id === d.id);
    const everyone = fbReady() && r && (r.syncedAt || state.sync.pending.some((j) => j.key === 'round:' + r.id));
    if (!confirm(everyone ? 'Delete this round from history and from everyone’s Stats?' : 'Delete this round from history?')) return;
    if (everyone) {
      state.sync.pending = state.sync.pending.filter((j) => j.key !== 'round:' + r.id);
      enqueue({ key: 'round:' + r.id, method: 'DELETE', path: lpath(`results/${r.id}`) });
      state.shared.results = (state.shared.results || []).filter((x) => x.round_id !== r.id);
    }
    state.history = state.history.filter((x) => x.id !== d.id); save(); go('history');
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
  if (ds.photo) { if (committed && el.files && el.files[0]) setPhoto(ds.photo, el.files[0]); return; }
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
    if (p) {
      p[f] = f === 'index' ? (val === '' ? '' : num(val)) : val;
      p.dirty = true; save();
      if (committed) { savePlayer(p); softRender(['player']); } // straight to the group
    }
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
  } else if (form === 'join') joinGroup(e.target.elements.code.value);
  else if (form === 'create') createGroup(e.target);
});
document.addEventListener('input', (e) => onField(e.target, false));
document.addEventListener('change', (e) => onField(e.target, true));

/* ---------------- boot ---------------- */
seedKnownPlayers();
route();
if (state.libUpload) { delete state.libUpload; state.history.filter((r) => !r.syncedAt).forEach(queueRound); save(); }
pullShared();
flushQueue();
openLive(state.round);
window.addEventListener('online', () => { flushQueue(); softRender(ROUND_VIEWS); });
window.addEventListener('offline', () => softRender(ROUND_VIEWS));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  flushQueue(); refreshLiveList(); pullShared();
  // Phones may drop the stream while asleep; reopen it.
  if (state.round && state.round.live) openLive(state.round);
});
// Retry anything waiting to send every 15 seconds.
setInterval(() => { if (state.sync.pending.length && navigator.onLine) flushQueue(); }, 15000);
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadWorker = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // Look for a new version whenever the app comes back to the foreground.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  // A new version took over: reload once to show it (not mid-typing).
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadWorker || reloading) return;
    const a = document.activeElement;
    if (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) return;
    reloading = true;
    location.reload();
  });
}
