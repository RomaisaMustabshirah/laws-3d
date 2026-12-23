// server.js — the Laws game server, and the Arbiter.
//
//   node server.js            same Wi-Fi: the big screen at http://localhost:8000, phones at http://<this PC>:8000/join
//   node server.js --online   anyone, anywhere: also opens a free Cloudflare link (needs cloudflared)
//
// The server judges every law itself, with the game's own rule engine (js/rules.js), so the game is
// always open: players can join, run and write laws at any hour, with or without a big screen.
// The big screen is a view of the game for a TV, plus the host's moderator panel.
// On a laptop only Node's built-in modules are used: nothing to install. Online, progress goes to a
// Postgres database (DATABASE_URL), which needs the `pg` package: see store.js.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RuleEngine, validateRule } from './js/rules.js';
import { openStore } from './store.js';
import { isRude } from './filter.js';

// ---------------------------------------------------------------- settings
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || process.env.LAWS_PORT || 8000);   // hosts like Render set PORT
const HOST_KEY = process.env.LAWS_HOST_KEY || '';   // on a hosted server: the big screen's password (?host=…)
const SAVE_FILE = path.join(ROOT, 'saves', 'players.json');               // progress survives a restart
const SAVED_FIELDS = ['pid', 'name', 'secret', 'colony', 'points', 'earned', 'stage', 'best', 'best_at', 'deaths'];

const PROPOSE_COST = 20;        // points a law costs
const START_POINTS = 20;        // everyone can afford one law straight away
const RACE_STAGE_BASE = 10;     // clearing a stage pays this + the number of the stage you reach…
const RACE_STAGE_MAX = 50;      // …up to this
const RACE_LAW_SAVE = 5;        // your blessing (a ward) saves another runner from death
const SAVE_COOLDOWN = 10;       // seconds before the same ward can pay for the same runner again
const RACE_ZONE_DEATH = 2;      // a runner dies on your colony's island: every member earns this
const RACE_LAW_KILL = 10;       // your law kills another player's runner: you earn this
const REPEAL_OWN = 10;          // repealing your own law
const REPEAL_OTHER = 30;        // repealing someone else's: destroying costs more than creating
const REPROPOSE_BAN = 120;      // seconds before a repealed law can be written again
const LEAVE_GRACE = Number(process.env.LAWS_LEAVE_GRACE || 20);   // no page open this long: you've left,
                                                                  // and your laws are lifted
const POLL_TIMEOUT = 8;         // a page that stops asking for updates this long is gone (pages ask every second)
const RACE_BOARD_SIZE = 20;     // the leaderboard sent out shows the top 20; everyone also gets their own rank
const COLONIES = [
  { id: 0, name: 'Amber', color: '#ffb020' },
  { id: 1, name: 'Violet', color: '#a970ff' },
  { id: 2, name: 'Teal', color: '#20d0c0' },
];

// ---------------------------------------------------------------- state
const players = new Map();      // pid → player
const engine = new RuleEngine(); // the rulebook: numbers, authors, locks, which law overrules which
const ruleKills = new Map();    // rule id → runners it has killed
const ruleSaves = new Map();    // rule id → times a blessing saved a runner
const recentlyRepealed = new Map();  // law key → when it was repealed (no repeal/re-write ping-pong)
let gone = [];                  // recently removed laws: { id, text, how } so screens can say why
const feed = [];                // recent happenings, newest last
const lastSeen = new Map();     // pid → when their last page was last heard from (it counts towards leaving)
const clients = new Set();      // open pages: { role, pid, send(json) } (streams) or { …, cid, queue, seen } (polling)
let gameStart = Date.now();
let raceDirty = false;
// the address phones should use: set by --online, by hand, or by the host (Render tells us its own address)
let publicUrl = (process.env.LAWS_PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');

const now = () => Date.now() / 1000;
const token = (n = 9) => crypto.randomBytes(n).toString('base64url');
// names are unique however they're typed: "Sara", "SARA", "Ｓａｒａ" and "Sa\u200Bra" are all the same name
const nameKey = (s) => s.normalize('NFKC').toLocaleLowerCase();
const cleanName = (s) => String(s ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '')
  .split(/\s+/).filter(Boolean).join(' ').slice(0, 16);
const findByName = (name) => [...players.values()].find((p) => nameKey(p.name) === nameKey(name));
const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ---------------------------------------------------------------- secret codes
// Each runner picks their own code when they first enter. Only a salted hash is kept, never the code.
const CODE_MIN = 4;
const CODE_TRIES = 5;           // wrong codes for one name before it's locked…
const CODE_LOCK = 300;          // …for this many seconds
const tries = new Map();        // name key → { fails, until }
const cleanCode = (s) => String(s ?? '').trim().toLowerCase().slice(0, 40);   // capitals don't matter
function hashCode(code, salt = crypto.randomBytes(12).toString('base64url')) {
  return `${salt}:${crypto.scryptSync(code, salt, 32).toString('base64url')}`;
}
function codeMatches(secret, code) {
  const [salt] = String(secret).split(':');
  return !!salt && sameSecret(hashCode(code, salt), secret);
}

const lawKey = (r) => JSON.stringify([r.when, r.do, r.for]);
const stageReward = (stage) => Math.min(RACE_STAGE_BASE + stage, RACE_STAGE_MAX);

// ---------------------------------------------------------------- saving progress (and the rulebook)
// A runner's account is their name: no two runners share one, and typing it on any phone brings them back.
let store = null;               // a file on a laptop, the database online (store.js)

function saveSnapshot() {
  return {
    players: [...players.values()].map((p) => Object.fromEntries(SAVED_FIELDS.map((k) => [k, p[k]]))),
    rulebook: engine.rules.map((r) => ({
      id: r.id, text: r.text, when: r.when, target: r.target, do: r.do, for: r.for,
      author: r.author, addedAt: r.addedAt,
    })),
  };
}

function applySaved(saved) {
  for (const d of saved.players || []) {
    if (!d || !d.pid || !d.name || findByName(String(d.name))) continue;
    const p = newPlayer(String(d.pid), String(d.name).slice(0, 16), Number(d.colony || 0) % COLONIES.length);
    Object.assign(p, {
      secret: d.secret ? String(d.secret) : null,
      points: Number(d.points ?? START_POINTS), earned: Number(d.earned || 0),
      stage: Number(d.stage || 0), best: Number(d.best || 0), best_at: Number(d.best_at || 0),
      deaths: Number(d.deaths || 0),
    });
    players.set(p.pid, p);
  }
  for (const r of (saved.rulebook || []).sort((a, b) => a.id - b.id)) {
    const res = engine.add({ text: r.text, when: r.when, target: r.target, do: r.do, for: r.for }, r.author || null, r.id);
    if (res.ok && r.addedAt) res.rule.addedAt = r.addedAt;
  }
  return [players.size, engine.rules.length];
}

let lastSaved = '';
let saving = null;              // the save in progress, so two never overlap
let saveFailing = false;
function saveIfChanged() {
  if (saving || !store) return saving;
  const snapshot = saveSnapshot();
  const text = JSON.stringify(snapshot);
  if (text === lastSaved) return null;
  saving = store.save(snapshot)
    .then(() => {
      lastSaved = text;
      if (saveFailing) console.log('  progress is being saved again');
      saveFailing = false;
    })
    .catch((e) => {
      // nothing is lost: everything is still in memory, and the next save tries again
      if (!saveFailing) console.log(`  couldn't save progress (${e.message}); retrying every few seconds`);
      saveFailing = true;
    })
    .finally(() => { saving = null; });
  return saving;
}

// ---------------------------------------------------------------- players
function newPlayer(pid, name, colony) {
  return {
    pid, name, secret: null, colony, points: START_POINTS, earned: 0,
    stage: 0, best: 0, best_at: 0, deaths: 0, last_seen: 0,
    away_since: null, savedBy: new Map(),
  };
}

function leaderboardOrder() {
  return [...players.values()].sort((a, b) =>
    (b.points - a.points) || (b.best - a.best) || ((a.best_at || 1e12) - (b.best_at || 1e12)));
}

function rankOf(p) {
  return leaderboardOrder().indexOf(p) + 1 || null;
}

// what a player may see about themselves (includes their secret pid)
function own(p) {
  return {
    pid: p.pid, name: p.name, colony: p.colony, points: p.points, earned: p.earned,
    frozen: false, pending: false, repealing: null, stage: p.stage, best: p.best, rank: rankOf(p),
  };
}

// what everyone may see about a player: never the pid, or anyone could act as them
function publicPlayer(p) {
  return { name: p.name, colony: p.colony, earned: p.earned, frozen: false };
}

function raceBoard() {
  const t = now();
  return leaderboardOrder().slice(0, RACE_BOARD_SIZE).map((p) => ({
    name: p.name, colony: p.colony, points: p.points, stage: p.stage, best: p.best,
    time: Math.round(p.best_at * 10) / 10, deaths: p.deaths, running: t - p.last_seen < 8,
  }));
}

function colonyScores() {
  return COLONIES.map((c) => {
    const members = [...players.values()].filter((p) => p.colony === c.id);
    return { ...c, members: members.length, earned: members.reduce((s, p) => s + p.earned, 0) };
  });
}

function give(p, amount) {
  p.points += amount;
  p.earned += amount;
}

// ---------------------------------------------------------------- the rulebook
function repealPrice(rule, pid) {
  return rule.author && rule.author.pid === pid ? REPEAL_OWN : REPEAL_OTHER;
}

// The rulebook as one page sees it: full rules (every phone runs its own world under them), authors
// without their pids, "mine" on that phone's own laws, the price and lock of repealing each.
// pid null = the big screen.
function rulebookFor(pid) {
  const over = engine.overruled();
  return engine.rules.map((r) => ({
    id: r.id, text: r.text, when: r.when, target: r.target, do: r.do, for: r.for,
    author: r.author ? { name: r.author.name, colony: r.author.colony } : null,
    mine: !!(pid && r.author && r.author.pid === pid),
    overruledBy: over.has(r.id) ? over.get(r.id).by : null,
    lockLeft: engine.lockLeft(r),
    kills: ruleKills.get(r.id) || 0,
    saves: ruleSaves.get(r.id) || 0,
    repealCost: pid ? repealPrice(r, pid) : 0,
  }));
}

function sendRulebook() {
  for (const c of clients) {
    c.push({ type: 'rulebook', rules: rulebookFor(c.role === 'host' ? null : c.pid), gone: gone.slice(-5) });
  }
}

function forgetLaw(rule, how) {
  engine.remove(rule.id);
  ruleKills.delete(rule.id);
  ruleSaves.delete(rule.id);
  gone.push({ id: rule.id, text: rule.text, how, at: Date.now() });
  gone = gone.slice(-10);
}

// Judge a law and, if it stands, add it. author: { pid, name, colony } or null for the host.
// Returns { ok, rule, overrules, errors }.
function judge(raw, author) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['That isn\'t a law.'] };
  if (isRude(raw.text)) return { ok: false, errors: ['The Arbiter won\'t announce that. Try other words.'] };
  const check = validateRule(raw);
  if (!check.ok) return { ok: false, errors: check.errors };
  const at = recentlyRepealed.get(lawKey(check.rule));
  const left = at ? Math.ceil(REPROPOSE_BAN - (Date.now() - at) / 1000) : 0;
  if (left > 0) return { ok: false, errors: [`That law was repealed recently. It can be written again in ${left} seconds.`] };
  const before = engine.overruled();
  const res = engine.add(check.rule, author);
  if (!res.ok) return res;
  const after = engine.overruled();
  const overrules = [...after.keys()].filter((id) => !before.has(id) && after.get(id).by === res.rule.id);
  return { ok: true, rule: res.rule, overrules, errors: [] };
}

// ---------------------------------------------------------------- live updates
function send(msg, { role = null, pid = null } = {}) {
  for (const c of clients) {
    if (role && c.role !== role) continue;
    if (pid && c.pid !== pid) continue;
    c.push(msg);
  }
}

function addFeed(text, colony = null) {
  const item = { text, colony, at: now() };
  feed.push(item);
  feed.splice(0, Math.max(0, feed.length - 30));
  send({ type: 'feed', item });
}

function pushPlayer(p) {
  send({ type: 'you', player: own(p) }, { pid: p.pid });
}

function pushScores() {
  const colonies = colonyScores();
  send({ type: 'scores', colonies, players: [...players.values()].map(publicPlayer) }, { role: 'host' });
  send({ type: 'scores', colonies }, { role: 'phone' });     // phones only show the colonies
}

// the first messages a page gets when it starts listening
function greet(c) {
  if (c.role === 'host') {
    c.push({ type: 'hello', players: [...players.values()].map(publicPlayer), colonies: colonyScores(),
             feed: feed.slice(-10), race: raceBoard() });
    c.push({ type: 'rulebook', rules: rulebookFor(null), gone: [] });
    console.log('  big screen connected');
  } else {
    c.push({ type: 'scores', colonies: colonyScores() });
    c.push({ type: 'rulebook', rules: rulebookFor(c.pid), gone: [] });
    c.push({ type: 'race', board: raceBoard() });
    if (players.has(c.pid)) c.push({ type: 'you', player: own(players.get(c.pid)) });
  }
}

// A player with no page open for LEAVE_GRACE seconds has left: their laws are lifted,
// so new players aren't stuck under laws nobody is around to answer for.
function checkLeavers() {
  const t = now();
  const here = new Set([...clients].map((c) => c.pid).filter(Boolean));
  let changed = false;
  for (const p of players.values()) {
    if (here.has(p.pid)) { p.away_since = null; continue; }
    if (p.away_since === null) { p.away_since = lastSeen.get(p.pid) ?? t; }
    if (t - p.away_since < LEAVE_GRACE) continue;
    const theirs = engine.rules.filter((r) => r.author && r.author.pid === p.pid);
    if (!theirs.length) continue;
    for (const r of theirs) forgetLaw(r, `${p.name} left the Culling`);
    const ids = theirs.map((r) => r.id).join(', ');
    addFeed(`${p.name} left. Rule${theirs.length > 1 ? 's' : ''} ${ids} lifted`, p.colony);
    changed = true;
  }
  if (changed) sendRulebook();
}

let lastBoard = '';
setInterval(() => {
  const t = now();
  for (const c of clients) {
    if (c.cid && t - c.seen > POLL_TIMEOUT) {
      clients.delete(c);
      if (c.pid) lastSeen.set(c.pid, Math.max(lastSeen.get(c.pid) || 0, c.seen));   // left when it stopped asking
    }
  }
  checkLeavers();
  const board = raceBoard();
  const snap = JSON.stringify(board.map((r) => [r.name, r.points, r.best, r.running]));
  if (snap !== lastBoard || raceDirty) {
    lastBoard = snap;
    raceDirty = false;
    send({ type: 'race', board });
    for (const p of players.values()) pushPlayer(p);     // ranks may have changed
  }
  // laws whose 90-second lock just ran out: tell everyone, so ✕ buttons unlock without a refresh
  if (engine.rules.some((r) => engine.lockLeft(r) === 0 && !r.unlockedSent)) {
    for (const r of engine.rules) if (engine.lockLeft(r) === 0) r.unlockedSent = true;
    sendRulebook();
  }
}, 500);
setInterval(saveIfChanged, 3000);

// ---------------------------------------------------------------- ghost runners
// Everyone on the same stage runs the same course, so each runner sees the others there as ghosts.
// Phones send where they are a few times a second; twice a second each gets where the others are.
const GHOST_FRESH = 2.5;        // seconds: a runner not heard from for longer isn't shown
const GHOST_MAX = 10;           // at most this many ghosts on one screen
setInterval(() => {
  const t = now();
  const byStage = new Map();
  for (const p of players.values()) {
    if (!p.ghost || t - p.ghost.t > GHOST_FRESH) continue;
    if (!byStage.has(p.ghost.stage)) byStage.set(p.ghost.stage, []);
    byStage.get(p.ghost.stage).push(p);
  }
  const pages = new Map();      // pid → its open pages, built once
  for (const c of clients) if (c.pid) (pages.get(c.pid) || pages.set(c.pid, []).get(c.pid)).push(c);
  for (const [stage, here] of byStage) {
    if (here.length < 2) continue;
    for (const p of here) {
      const list = here.filter((o) => o !== p).slice(0, GHOST_MAX).map((o) => ({
        n: o.name, c: o.colony, x: o.ghost.x, y: o.ghost.y, z: o.ghost.z, h: o.ghost.h,
      }));
      for (const c of pages.get(p.pid) || []) c.push({ type: 'ghosts', stage, list });
    }
  }
}, 500);

// ---------------------------------------------------------------- HTTP helpers
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};
// files the game needs; nothing else is served (not saves/, .git, server code)
const PUBLIC = [/^\/index\.html$/, /^\/join\.html$/, /^\/play\.html$/, /^\/[a-z]+\.css$/, /^\/js\/[\w-]+\.js$/,
                /^\/vendor\//, /^\/site\//];

function json(res, obj, status = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

function redirect(res, where) {
  res.writeHead(302, { Location: where, 'Content-Length': 0 });
  res.end();
}

function serveFile(res, urlPath, head = false) {
  const clean = path.posix.normalize(decodeURIComponent(urlPath));
  if (clean.includes('..') || !PUBLIC.some((re) => re.test(clean))) return json(res, { error: 'not found' }, 404);
  const file = path.join(ROOT, clean);
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return json(res, { error: 'not found' }, 404);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',        // never let the browser keep old copies of the game files
    });
    if (head) return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 20000) { resolve(null); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

// the computer running the server, opened directly (not through a tunnel or a host's proxy)
function isLocal(req) {
  const ip = req.socket.remoteAddress || '';
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const proxied = ['cf-connecting-ip', 'x-forwarded-for', 'cf-ray'].some((h) => req.headers[h]);
  return loopback && !proxied;
}

// the big screen: this computer, or on a hosted server whoever has the host key (https://…/?host=KEY)
function isHost(req, query) {
  if (isLocal(req)) return true;
  if (!HOST_KEY) return false;
  const key = req.headers['x-laws-host'] || (query && query.get('host')) || '';
  return !!key && sameSecret(key, HOST_KEY);
}

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return '127.0.0.1';
}

const joinBase = () => publicUrl || `http://${lanIp()}:${PORT}`;

// ---------------------------------------------------------------- live update channels
function openStream(req, res, query) {
  const role = query.get('role') === 'host' && isHost(req, query) ? 'host' : 'phone';
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',        // let proxies pass each event straight through
  });
  res.write(': open\n\n');
  const c = { role, pid: query.get('pid') || null, push: (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`) };
  clients.add(c);
  greet(c);
  const ping = setInterval(() => res.write(': ping\n\n'), 5000);   // keeps links open, notices closed pages
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(c);
    if (c.pid) lastSeen.set(c.pid, now());
    if (role === 'host') console.log('  big screen disconnected');
  });
}

// The same updates as the stream, collected by asking every second: for links that can't stream
// (Cloudflare's free quick tunnels hold event streams back).
function poll(req, res, query) {
  const cid = query.get('cid');
  let c = cid ? [...clients].find((x) => x.cid === cid) : null;
  if (!c) {
    const role = query.get('role') === 'host' && isHost(req, query) ? 'host' : 'phone';
    c = { role, pid: query.get('pid') || null, cid: token(), queue: [], seen: now() };
    c.push = (msg) => c.queue.push(msg);
    clients.add(c);
    greet(c);
  }
  c.seen = now();
  let out = c.queue;
  c.queue = [];
  // only the newest leaderboard, scores, rulebook and "you" matter: drop older copies
  const latest = new Map();
  out.forEach((m, i) => { if (['race', 'you', 'scores', 'rulebook', 'ghosts'].includes(m.type)) latest.set(m.type, i); });
  out = out.filter((m, i) => !latest.has(m.type) || latest.get(m.type) === i);
  json(res, { cid: c.cid, messages: out });
}

// ---------------------------------------------------------------- actions (POST)
// a name that's taken: only its code lets you in, and guessing is slowed down
function comeBack(p, code) {
  const key = nameKey(p.name);
  const t = tries.get(key);
  if (t && t.until > now()) {
    const mins = Math.ceil((t.until - now()) / 60);
    return [429, { field: 'code', error: `Too many wrong codes. ${p.name} is locked for ${mins} min.` }];
  }
  if (!code) {
    return [401, { field: 'code', taken: true, error: `${p.name} is taken. Type its code, or pick another name.` }];
  }
  if (!p.secret) p.secret = hashCode(code);     // a runner saved before codes existed: their first code becomes theirs
  else if (!codeMatches(p.secret, code)) {
    const fails = (t && t.until <= now() && t.fails >= CODE_TRIES ? 0 : t?.fails || 0) + 1;
    tries.set(key, { fails, until: fails >= CODE_TRIES ? now() + CODE_LOCK : 0 });
    const left = CODE_TRIES - fails;
    return [401, { field: 'code', taken: true, error: left > 0
      ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.`
      : `Wrong code. ${p.name} is locked for 5 min.` }];
  }
  tries.delete(key);
  console.log(`  ↺ ${p.name} returned`);
  return [200, { returning: true, player: own(p), rulebook: rulebookFor(p.pid), colonies: colonyScores(), race: raceBoard() }];
}

const routes = {
  // enter with a name and your code: a new name makes a new runner with that code; a name that's taken
  // needs its code, so nobody can play as someone else
  '/api/join'(body) {
    const name = cleanName(body.name);
    const code = cleanCode(body.code);
    if (!name) return [400, { error: 'Type a name first.' }];
    const known = findByName(name);
    if (known) return comeBack(known, code);
    if (isRude(name)) return [400, { field: 'name', error: 'Pick another name.' }];
    if (code.length < CODE_MIN) {
      return [400, { field: 'code', error: `Pick a secret code, at least ${CODE_MIN} characters.` }];
    }
    const sizes = COLONIES.map((c) => [...players.values()].filter((p) => p.colony === c.id).length);
    const colony = sizes.indexOf(Math.min(...sizes));          // the newcomer joins the smallest colony
    const p = newPlayer(token(), name, colony);
    p.secret = hashCode(code);
    players.set(p.pid, p);
    addFeed(`${name} joined ${COLONIES[colony].name}`, colony);
    pushScores();
    console.log(`  + ${name} joined ${COLONIES[colony].name}`);
    return [200, { returning: false, player: own(p), rulebook: rulebookFor(p.pid), colonies: colonyScores(), race: raceBoard() }];
  },

  // older pages called this to come back; it works the same as entering with a taken name
  '/api/resume'(body) {
    const p = findByName(cleanName(body.name));
    if (!p) return [404, { error: 'No runner with that name.' }];
    return comeBack(p, cleanCode(body.code));
  },

  // a player writes a law: the server judges it at once
  '/api/propose'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'Unknown player — join again.' }];
    if (p.points < PROPOSE_COST) return [402, { error: `A law costs ${PROPOSE_COST} points. You have ${p.points}.` }];
    const result = judge(body.rule, { pid: p.pid, name: p.name, colony: p.colony });
    if (!result.ok) {
      const verdict = { type: 'verdict', ok: false, ruleId: null, errors: result.errors, overrules: [] };
      send(verdict, { pid: p.pid });
      return [200, { ok: false, errors: result.errors }];
    }
    p.points -= PROPOSE_COST;
    const extra = result.overrules.length ? ` — it overrules Rule ${result.overrules.join(', ')}` : '';
    addFeed(`${p.name} wrote Rule ${result.rule.id}: “${result.rule.text}”${extra}`, p.colony);
    send({ type: 'verdict', ok: true, ruleId: result.rule.id, errors: [], overrules: result.overrules }, { pid: p.pid });
    sendRulebook();
    pushPlayer(p);
    pushScores();
    console.log(`  ⚖ Rule ${result.rule.id} by ${p.name}: ${result.rule.text}`);
    return [200, { ok: true, ruleId: result.rule.id, overrules: result.overrules }];
  },

  // anyone may repeal any law once its 90-second lock is over, and pays for it
  '/api/repeal'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'Unknown player — join again.' }];
    const rule = engine.rules.find((r) => r.id === body.ruleId);
    if (!rule) return [404, { error: 'That law no longer exists.' }];
    const left = engine.lockLeft(rule);
    if (left > 0) return [409, { error: `Rule ${rule.id} can be repealed in ${left} seconds.` }];
    const price = repealPrice(rule, p.pid);
    if (p.points < price) return [402, { error: `Repealing Rule ${rule.id} costs ${price} points. You have ${p.points}.` }];
    p.points -= price;
    recentlyRepealed.set(lawKey(rule), Date.now());
    forgetLaw(rule, `repealed by ${p.name}`);
    addFeed(`${p.name} repealed Rule ${rule.id} (${price})`, p.colony);
    send({ type: 'repeal_result', ruleId: rule.id, ok: true, price, error: '' }, { pid: p.pid });
    sendRulebook();
    pushPlayer(p);
    pushScores();
    return [200, { ok: true, price, ruleId: rule.id }];
  },

  // ---------- racing: every phone runs the course itself
  // where a runner is on their stage, for the others' ghosts
  '/api/run/pos'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'unknown player' }];
    const n = (v) => (Number.isFinite(Number(v)) ? Math.max(-1e4, Math.min(1e4, Number(v))) : 0);
    p.ghost = {
      stage: Math.max(1, Math.min(999, Math.trunc(Number(body.stage) || 1))),
      x: n(body.x), y: n(body.y), z: n(body.z), h: n(body.h), t: now(),
    };
    return [200, { ok: true }];
  },

  '/api/run/progress'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'unknown player' }];
    let stage = Math.max(1, Math.min(999, Math.trunc(Number(body.stage) || 1)));
    p.last_seen = now();
    if (stage !== p.stage) raceDirty = true;
    p.stage = stage;
    if (stage > p.best) {
      if (stage > p.best + 1 && p.best > 0) {     // one stage at a time: you can't skip ahead
        stage = p.best + 1;
        p.stage = stage;
      }
      const first = p.best > 0;
      p.best = stage;
      p.best_at = (Date.now() - gameStart) / 1000;
      raceDirty = true;
      if (first) {
        const reward = stageReward(stage);
        give(p, reward);
        send({ type: 'award', amount: reward, reason: `Stage ${stage - 1} cleared` }, { pid: p.pid });
        pushPlayer(p);
        pushScores();
        if (stage % 3 === 0) addFeed(`${p.name} reached Stage ${stage}`, p.colony);
      }
    }
    return [200, { ok: true, best: p.best }];
  },

  // a runner died: its island's colony earns a little; a law that killed it pays its author
  '/api/run/death'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'unknown player' }];
    p.deaths += 1;
    p.last_seen = now();
    raceDirty = true;
    if ([0, 1, 2].includes(body.colony)) {
      for (const m of players.values()) {
        if (m.colony === body.colony && m !== p) { give(m, RACE_ZONE_DEATH); pushPlayer(m); }
      }
    }
    const rule = body.ruleId != null ? engine.rules.find((r) => r.id === body.ruleId) : null;
    if (rule) {
      ruleKills.set(rule.id, (ruleKills.get(rule.id) || 0) + 1);
      sendRulebook();
      const author = rule.author && players.get(rule.author.pid);
      if (author && author !== p) {
        give(author, RACE_LAW_KILL);
        send({ type: 'award', amount: RACE_LAW_KILL, reason: `Rule ${rule.id} got ${p.name}` }, { pid: author.pid });
        pushPlayer(author);
        addFeed(`Rule ${rule.id} (${author.name}) got ${p.name}`, author.colony);
      }
    }
    pushScores();
    return [200, { ok: true }];
  },

  // a ward (a blessing) turned a death away: its author earns a little
  '/api/run/saved'(body) {
    const p = players.get(body.pid);
    if (!p) return [404, { error: 'unknown player' }];
    const rule = engine.rules.find((r) => r.id === body.ruleId);
    if (!rule || !rule.do.ward) return [200, { ok: false }];
    const t = now();
    if (t - (p.savedBy.get(rule.id) || 0) < SAVE_COOLDOWN) return [200, { ok: false }];
    p.savedBy.set(rule.id, t);
    ruleSaves.set(rule.id, (ruleSaves.get(rule.id) || 0) + 1);
    sendRulebook();
    const author = rule.author && players.get(rule.author.pid);
    if (author && author !== p) {
      give(author, RACE_LAW_SAVE);
      send({ type: 'award', amount: RACE_LAW_SAVE, reason: `Rule ${rule.id} saved ${p.name}` }, { pid: author.pid });
      pushPlayer(author);
      pushScores();
      addFeed(`Rule ${rule.id} (${author.name}) saved ${p.name}`, author.colony);
    }
    return [200, { ok: true }];
  },

  // ---------- the host's moderator panel (big screen)
  '/api/host/law'(body) {
    const result = judge(body.rule, null);
    if (!result.ok) return [200, { ok: false, errors: result.errors }];
    const extra = result.overrules.length ? ` — it overrules Rule ${result.overrules.join(', ')}` : '';
    addFeed(`The host wrote Rule ${result.rule.id}: “${result.rule.text}”${extra}`);
    sendRulebook();
    return [200, { ok: true, ruleId: result.rule.id, overrules: result.overrules }];
  },

  '/api/host/repeal'(body) {
    const rule = engine.rules.find((r) => r.id === body.ruleId);
    if (!rule) return [404, { ok: false, error: `There is no Rule ${body.ruleId}.` }];
    recentlyRepealed.set(lawKey(rule), Date.now());
    forgetLaw(rule, 'repealed by the host');
    addFeed(`The host repealed Rule ${rule.id}`);
    sendRulebook();
    return [200, { ok: true }];
  },

  '/api/host/clear'() {
    for (const r of [...engine.rules]) forgetLaw(r, 'the rulebook was cleared');
    engine.clear();
    addFeed('The host cleared every law');
    sendRulebook();
    return [200, { ok: true }];
  },

  // new game: everyone back to the start, every law forgotten (players stay joined)
  '/api/host/reset'() {
    gameStart = Date.now();
    engine.clear();
    ruleKills.clear();
    ruleSaves.clear();
    recentlyRepealed.clear();
    gone = [];
    for (const p of players.values()) {
      Object.assign(p, { points: START_POINTS, earned: 0, stage: 0, best: 0, best_at: 0, deaths: 0 });
      pushPlayer(p);
    }
    addFeed('New game. Every law is gone');
    send({ type: 'newgame' });
    sendRulebook();
    raceDirty = true;
    pushScores();
    return [200, { ok: true }];
  },

  // rounds on the big screen are just for its own practice runner now
  '/api/host/round'() {
    return [200, { ok: true }];
  },
};

// ---------------------------------------------------------------- the server
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const head = req.method === 'HEAD';
      if (p === '/' || p === '/index.html') {
        if (!isHost(req, url.searchParams)) return redirect(res, '/join');   // everyone else gets the name board
        return serveFile(res, '/index.html', head);
      }
      if (p === '/join' || p === '/join/') return serveFile(res, '/join.html', head);
      if (p === '/play' || p === '/play/') return serveFile(res, '/play.html', head);
      if (p === '/api/info') {
        return json(res, { joinUrl: `${joinBase()}/join`, online: !!publicUrl, cost: PROPOSE_COST,
                           start: START_POINTS, colonies: COLONIES, arbiter: 'server' });
      }
      if (p === '/api/me') {
        const pl = players.get(url.searchParams.get('pid'));
        if (!pl) return json(res, { error: 'unknown player' }, 404);
        return json(res, { player: own(pl), rulebook: rulebookFor(pl.pid), colonies: colonyScores(), race: raceBoard() });
      }
      if (p === '/api/poll') return poll(req, res, url.searchParams);
      if (p === '/api/events') return openStream(req, res, url.searchParams);
      if (p.startsWith('/api/')) return json(res, { error: 'not found' }, 404);
      return serveFile(res, p, head);
    }
    if (req.method === 'POST') {
      if (p.startsWith('/api/host/') && !isHost(req, null)) return json(res, { error: 'Only the big screen can do that.' }, 403);
      const fn = routes[p];
      if (!fn) return json(res, { error: 'not found' }, 404);
      const body = await readBody(req);
      if (!body || typeof body !== 'object') return json(res, { error: 'bad request' }, 400);
      const [status, out] = fn(body);
      return json(res, out, status);
    }
    json(res, { error: 'method not allowed' }, 405);
  } catch (e) {
    console.error('  error:', e);
    if (!res.headersSent) json(res, { error: 'server error' }, 500);
  }
});
server.on('clientError', (err, socket) => socket.destroy());

// ---------------------------------------------------------------- --online: a free Cloudflare link
function findCloudflared() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'],
                             { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/)[0].trim() || null;
  } catch (e) {
    return null;
  }
}

function startTunnel() {
  return new Promise((resolve) => {
    const exe = findCloudflared();
    if (!exe) {
      console.log('  --online needs cloudflared. Install it once with:');
      console.log('      winget install --id Cloudflare.cloudflared');
      console.log('  then close and reopen cmd. Carrying on Wi-Fi only.');
      return resolve(null);
    }
    // --protocol http2: ordinary HTTPS (TCP 443). The default, QUIC over UDP, is blocked on many networks.
    const proc = spawn(exe, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://localhost:${PORT}`],
                       { stdio: ['ignore', 'pipe', 'pipe'] });
    const recent = [];
    let done = false;
    let connected = false;
    const onLine = (line) => {
      recent.push(line);
      recent.splice(0, Math.max(0, recent.length - 6));
      // the tunnel's own address, not https://api.trycloudflare.com (the service that hands out tunnels)
      for (const m of line.matchAll(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/g)) {
        if (m[1] !== 'api' && !publicUrl) {
          publicUrl = `https://${m[1]}.trycloudflare.com`;
          if (!done) { done = true; resolve(proc); }
        }
      }
      if (!connected && line.includes('Registered tunnel connection')) {
        connected = true;
        console.log('  online link is connected: phones can open it now');
      }
    };
    let buf = '';
    const feedOut = (chunk) => {
      buf += chunk.toString();
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach(onLine);
    };
    proc.stdout.on('data', feedOut);
    proc.stderr.on('data', feedOut);
    console.log('  opening the online link (up to 30 s)...');
    setTimeout(() => {
      if (done) return;
      done = true;
      console.log("  Cloudflare didn't give a link. Carrying on Wi-Fi only. Its last words:");
      for (const l of recent) console.log('    ' + l);
      resolve(proc);
    }, 30000);
  });
}

// ---------------------------------------------------------------- start
let nPlayers = 0, nLaws = 0;
try {
  store = await openStore({ saveFile: SAVE_FILE });
  [nPlayers, nLaws] = applySaved(await store.load());
} catch (e) {
  // never start with an empty game over real progress: stop, and the host (Render) starts us again
  console.error(`  couldn't load progress: ${e.message}`);
  process.exit(1);
}
lastSaved = JSON.stringify(saveSnapshot());
server.listen(PORT, '0.0.0.0', async () => {
  console.log('');
  console.log('  LAWS game server (the Arbiter)');
  console.log(`  Progress    : kept in ${store.where}` +
    (nPlayers || nLaws ? ` (${nPlayers} runner${nPlayers === 1 ? '' : 's'} and ${nLaws} law${nLaws === 1 ? '' : 's'} loaded)` : ''));
  const tunnel = process.argv.includes('--online') ? await startTunnel() : null;
  if (process.env.RENDER || (HOST_KEY && publicUrl && !publicUrl.includes('trycloudflare'))) {
    console.log(`  Big screen  : ${publicUrl || 'https://<this address>'}/?host=<your LAWS_HOST_KEY>   (optional)`);
  } else {
    console.log(`  Big screen  : http://localhost:${PORT}   (optional)`);
  }
  console.log(`  Players join: ${joinBase()}/join   ${publicUrl ? '(any network, any country)' : '(same Wi-Fi)'}`);
  console.log('  Stop        : Ctrl + C');
  console.log('');
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n  saving and stopping…');
    if (tunnel) tunnel.kill();
    const last = setTimeout(() => process.exit(0), 15000);   // never hang on the way out
    try {
      await saving;
      await store.save(saveSnapshot());
      await store.close();
    } catch (e) {
      console.log(`  couldn't save on the way out: ${e.message}`);
    }
    clearTimeout(last);
    console.log('  stopped');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
});
