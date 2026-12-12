// Writes data sent by the Wolf app (via repository_dispatch) into CSV files.
//
//   data/players.csv  one row per player: the shared directory and handicap index
//   data/rounds.csv   one row per round
//   data/results.csv  one row per player per round (totals, points, money)
//   data/holes.csv    one row per player per hole
//
// Saving the same round again replaces its rows, so re-sending is safe.
import fs from 'node:fs';
import path from 'node:path';

const DATA = 'data';
const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const type = event.action;
const payload = event.client_payload || {};

const SCHEMAS = {
  players: ['id', 'name', 'index', 'updated_at'],
  rounds: ['round_id', 'date', 'course', 'tee', 'rating', 'slope', 'holes', 'players', 'dollars_per_point', 'saved_at'],
  results: ['round_id', 'date', 'course', 'player_id', 'player', 'index', 'course_handicap', 'strokes', 'holes_played',
    'gross', 'net', 'points', 'money', 'wolf_w', 'wolf_l', 'wolf_t'],
  holes: ['round_id', 'date', 'player_id', 'player', 'hole', 'par', 'si', 'gross', 'strokes', 'net', 'role', 'wolf_call', 'points'],
};

/* ---------- CSV helpers ---------- */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((v) => v !== ''));
}

function readTable(name) {
  const file = path.join(DATA, `${name}.csv`);
  if (!fs.existsSync(file)) return [];
  const [header, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function cell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function writeTable(name, rows) {
  const cols = SCHEMAS[name];
  const out = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
  fs.mkdirSync(DATA, { recursive: true });
  if (payload.dry_run) { console.log(`--- ${name}.csv (dry run) ---\n${out}`); return; }
  fs.writeFileSync(path.join(DATA, `${name}.csv`), out);
}

/* ---------- input cleaning ---------- */
// Text: single line, trimmed, capped, and never starting with a spreadsheet formula character.
function text(v, max = 80) {
  let s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}
function number(v) {
  if (v === '' || v == null) return '';
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : '';
}
const id = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
const now = new Date().toISOString();

/* ---------- players ---------- */
function upsertPlayers(incoming) {
  const players = readTable('players');
  let changed = 0;
  for (const p of incoming) {
    const name = text(p.name, 60);
    if (!name) continue;
    const pid = id(p.id);
    const existing = players.find((x) => (pid && x.id === pid)) ||
      players.find((x) => x.name.toLowerCase() === name.toLowerCase());
    const index = number(p.index);
    if (existing) {
      if (existing.name !== name || (index !== '' && String(existing.index) !== String(index))) {
        existing.name = name;
        if (index !== '') existing.index = index;
        existing.updated_at = now;
        changed++;
      }
    } else {
      players.push({ id: pid || id(name.replace(/\s+/g, '-')), name, index, updated_at: now });
      changed++;
    }
  }
  players.sort((a, b) => a.name.localeCompare(b.name));
  writeTable('players', players);
  console.log(`Players: ${changed} added or updated, ${players.length} total.`);
}

/* ---------- rounds ---------- */
function saveRound(r) {
  const roundId = id(r.id);
  if (!roundId) throw new Error('Round is missing an id.');
  const date = text(r.date, 10);
  const course = text(r.course, 100);
  const players = Array.isArray(r.players) ? r.players : [];
  const holes = Array.isArray(r.holes) ? r.holes : [];
  const byId = Object.fromEntries(players.map((p) => [id(p.id), text(p.name, 60)]));

  const rounds = readTable('rounds').filter((x) => x.round_id !== roundId);
  rounds.push({
    round_id: roundId, date, course, tee: text(r.tee, 40), rating: number(r.rating), slope: number(r.slope),
    holes: number(r.holes_played), players: players.map((p) => text(p.name, 60)).join(' / '),
    dollars_per_point: number(r.dollars_per_point), saved_at: now,
  });
  rounds.sort((a, b) => a.date.localeCompare(b.date) || a.round_id.localeCompare(b.round_id));
  writeTable('rounds', rounds);

  const results = readTable('results').filter((x) => x.round_id !== roundId);
  for (const p of players) {
    results.push({
      round_id: roundId, date, course, player_id: id(p.id), player: text(p.name, 60), index: number(p.index),
      course_handicap: number(p.course_handicap), strokes: number(p.strokes), holes_played: number(p.holes_played),
      gross: number(p.gross), net: number(p.net), points: number(p.points), money: number(p.money),
      wolf_w: number(p.wolf_w), wolf_l: number(p.wolf_l), wolf_t: number(p.wolf_t),
    });
  }
  writeTable('results', results);

  const holeRows = readTable('holes').filter((x) => x.round_id !== roundId);
  for (const h of holes) {
    for (const s of Array.isArray(h.scores) ? h.scores : []) {
      const pid = id(s.player_id);
      holeRows.push({
        round_id: roundId, date, player_id: pid, player: byId[pid] || '', hole: number(h.hole), par: number(h.par),
        si: number(h.si), gross: number(s.gross), strokes: number(s.strokes), net: number(s.net),
        role: text(s.role, 10), wolf_call: text(h.wolf_call, 10), points: number(s.points),
      });
    }
  }
  writeTable('holes', holeRows);

  // Keep the directory current with the handicaps used in this round.
  upsertPlayers(players.map((p) => ({ id: p.id, name: p.name, index: p.index })));
  console.log(`Round ${roundId} at ${course}: ${players.length} players, ${holes.length} holes.`);
}

if (type === 'save-round') saveRound(payload.round || {});
else if (type === 'update-players') upsertPlayers(Array.isArray(payload.players) ? payload.players : []);
else throw new Error(`Unknown event type: ${type}`);
