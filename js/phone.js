// phone.js — the audience's page: join a colony, spend points to propose laws.

import { PRESETS } from './presets.js';
import { validateRule, isBlessing } from './rules.js';
import { openLive } from './live.js';
import { readLaw } from './words.js';

const $ = (id) => document.getElementById(id);

let me = null;
let info = { cost: 20, colonies: [] };
let chosenPick = null;      // index into PRESETS, or null when using the builder
let mode = 'words';         // which way the law is being written: 'words' | 'pick' | 'builder'
let toastTimer = null;
let events = null;
const LINK_ROOM = new URLSearchParams(location.search).get('room');   // opened from a private game's link

// ---------------------------------------------------------------- storage (rejoin after refresh)
function savePid(pid) {
  try { localStorage.setItem('laws-pid', pid); } catch (e) { /* private mode */ }
}
function loadPid() {
  try { return localStorage.getItem('laws-pid'); } catch (e) { return null; }
}
function forgetPid() {
  try { localStorage.removeItem('laws-pid'); } catch (e) { /* private mode */ }
}
function enteredThisVisit() {
  try { return sessionStorage.getItem('laws-entered') === '1'; } catch (e) { return false; }
}
function markEntered() {
  try { sessionStorage.setItem('laws-entered', '1'); } catch (e) { /* private mode */ }
}

// ---------------------------------------------------------------- server calls
async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function colonyOf(id) {
  return info.colonies.find((c) => c.id === id) || { name: '?', color: '#f5c542' };
}

// ---------------------------------------------------------------- the gate
function gateStatus(text, bad = true) {
  $('join-status').textContent = text;
  $('join-status').className = bad ? 'status bad' : 'status good';
}

// one name, one runner: a new name joins with the code you choose; a taken name needs its code
async function join() {
  const name = $('name').value.trim();
  const code = $('code').value.trim();
  if (!name) { $('name').focus(); return gateStatus('Type a name first.'); }
  if (!code) { $('code').focus(); return gateStatus('Your secret code too.'); }
  $('join-btn').disabled = true;
  try {
    const res = await fetch('/api/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, code, room: LINK_ROOM }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      gateStatus(data.error || `Error ${res.status}`);
      if (data.field === 'code') { $('code').value = ''; $('code').focus(); }
      if (data.field === 'name') { $('name').select(); $('name').focus(); }
      return;
    }
    $('code').value = '';
    savePid(data.player.pid);
    enter(data);
    toast(data.returning ? `Welcome back, ${data.player.name}.` : `Welcome, ${data.player.name}. Don't forget your code.`);
    if (data.roomProblem) notice(data.roomProblem);
    forgetLinkRoom();
  } catch (e) {
    gateStatus("Can't reach the game. Check your connection and try again.");
  } finally {
    $('join-btn').disabled = false;
  }
}

function showWelcome(data) {
  const p = data.player;
  $('wb-name').textContent = p.name;
  $('wb-points').textContent = p.points;
  $('wb-stage').textContent = Math.max(1, p.best);
  $('welcome').classList.remove('hidden');
  $('pact').classList.add('hidden');
  $('wb-go').onclick = () => enter(data);
  $('wb-other').onclick = () => {
    forgetPid();
    $('welcome').classList.add('hidden');
    $('pact').classList.remove('hidden');
    $('name').focus();
  };
}

function enter(data) {
  me = data.player;
  markEntered();
  $('screen-join').classList.add('hidden');
  $('screen-play').classList.remove('hidden');
  renderMe();
  renderRules(data.rulebook || []);
  renderColonies(data.colonies || []);
  renderRace(data.race || []);
  listen();
}

// ---------------------------------------------------------------- live updates
function listen() {
  if (events) events.close();
  events = openLive({ pid: me.pid }, (msg) => {
    if (msg.type === 'you') { me = msg.player; renderMe(); }
    if (msg.type === 'scores') renderColonies(msg.colonies);
    if (msg.type === 'rulebook') renderRules(msg.rules);
    if (msg.type === 'feed') addFeed(msg.item);
    if (msg.type === 'award') toast(`${msg.reason}  +${msg.amount}`);
    if (msg.type === 'verdict') onVerdict(msg);
    if (msg.type === 'repeal_result') {
      const s = $('propose-status');
      s.textContent = msg.ok ? `Rule ${msg.ruleId} has been repealed (−${msg.price} points).` : msg.error;
      s.className = msg.ok ? 'status good' : 'status bad';
    }
    if (msg.type === 'race') renderRace(msg.board);
    if (msg.type === 'deleted') {      // this name was deleted (from the privacy page): start fresh
      forgetPid();
      location.replace('/join');
      return;
    }
    if (msg.type === 'room') {
      // moved to another game (or it ended): start this page again in the right one
      if (msg.ended) remember('laws-room-ended', '1');
      location.replace(location.pathname + (EMBEDDED ? '?embed=1' : ''));
    }
  });
}

function onVerdict(v) {
  const s = $('propose-status');
  if (v.ok) {
    const over = v.overrules && v.overrules.length ? ` It overrules Rule ${v.overrules.join(', ')}.` : '';
    s.textContent = `ACCEPTED as Rule ${v.ruleId}.${over}`;
    s.className = 'status good';
  } else {
    s.textContent = 'REJECTED: ' + (v.errors || []).join(' ');
    s.className = 'status bad';
    notice((v.errors || []).join(' ') || 'The Arbiter refused it.');
  }
}

// ---------------------------------------------------------------- drawing
function renderMe() {
  const c = colonyOf(me.colony);
  document.documentElement.style.setProperty('--colony', c.color);
  $('me-name').textContent = me.name;
  $('me-colony').textContent = `${c.name} colony`;
  $('me-points').textContent = me.points;
  $('cost').textContent = `(costs ${info.cost} points)`;
  // the button stays tappable when you're short of points: tapping it says why it can't go through
  const short = me.points < info.cost;
  $('propose-btn').disabled = !!me.pending;
  $('propose-btn').classList.toggle('short', short);
  $('propose-btn').textContent = me.pending ? 'The Arbiter is judging…' : 'Send to the Arbiter';
  $('propose-need').textContent = short ? needText() : '';
  $('propose-need').classList.toggle('hidden', !short);
  renderRoom();
}

// ---------------------------------------------------------------- private games
const roomUrl = () => `${location.origin}/join?room=${me.room}`;
function renderRoom() {
  const inRoom = !!me.room;
  $('room-on').classList.toggle('hidden', !inRoom);
  $('room-off').classList.toggle('hidden', inRoom);
  document.body.classList.toggle('in-room', inRoom);
  if (!inRoom) return;
  $('room-url').value = roomUrl();
  $('room-count').textContent = me.roomPlayers > 1 ? `(${me.roomPlayers} here)` : '(just you so far)';
  $('room-share').classList.toggle('hidden', !navigator.share);
}

async function startRoom() {
  $('room-new').disabled = true;
  // from the laws drawer in a run: the run reopens with the link ready on the pause screen
  if (EMBEDDED) remember('laws-room-new', '1');
  try {
    await post('/api/room/new', { pid: me.pid });     // the page reloads into it when the server says so
  } catch (e) {
    notice(e.message);
    $('room-new').disabled = false;
  }
}

async function copyRoom() {
  try {
    await navigator.clipboard.writeText(roomUrl());
  } catch (e) {
    $('room-url').select();
    document.execCommand('copy');
  }
  notice('Link copied. Send it to your friends.', false);
}

function shareRoom() {
  navigator.share({ title: 'Laws', text: `Play Laws with me. Our private game:`, url: roomUrl() }).catch(() => {});
}

async function leaveRoom() {
  if (!confirm('Leave this private game? Your points here stay behind, and it ends once everyone has left.')) return;
  try { await post('/api/room/leave', { pid: me.pid }); } catch (e) { notice(e.message); }
}

function remember(key, value) {
  try { sessionStorage.setItem(key, value); } catch (e) { /* private mode */ }
}
function recall(key) {
  try { const v = sessionStorage.getItem(key); sessionStorage.removeItem(key); return v; } catch (e) { return null; }
}
// once you're in, the address no longer needs ?room= (so a reload after leaving doesn't pull you back)
function forgetLinkRoom() {
  if (LINK_ROOM) history.replaceState(null, '', location.pathname + (EMBEDDED ? '?embed=1' : ''));
}

function renderRules(rules) {
  const ol = $('rules');
  ol.replaceChildren();
  if (!rules.length) {
    const li = document.createElement('li');
    li.textContent = 'No laws yet. The world is innocent.';
    ol.appendChild(li);
    return;
  }
  const now = Date.now();
  for (const r of rules) {
    const li = document.createElement('li');
    if (r.overruledBy) li.classList.add('over');
    li.textContent = `${r.id}. ${r.text}`;
    if (r.do && isBlessing(r)) {
      li.classList.add('blessing');
      const tag = document.createElement('span');
      tag.className = 'bless-tag';
      tag.textContent = 'blessing';
      li.prepend(tag);
    }
    const by = document.createElement('span');
    by.className = 'by';
    by.textContent = r.author ? `— ${r.author.name} (${colonyOf(r.author.colony).name})` : '— the host';
    if (r.mine) by.textContent += ' · yours';
    const aim = { leader: 'hits the leader', others: r.mine ? 'hits everyone but you' : 'hits everyone but its author' }[r.who]
      || (r.who && r.who.startsWith('colony:') ? `hits ${colonyOf(Number(r.who.slice(7))).name} runners` : '');
    if (aim) by.textContent += ` · ${aim}`;
    if (r.while) by.textContent += ` · only on ${r.while.slice(3)}`;
    if (r.kills) by.textContent += ` · ☠ ${r.kills}`;
    if (r.saves) by.textContent += ` · ✦ saved ${r.saves}`;
    if (r.overruledBy) by.textContent += ` · overruled by Rule ${r.overruledBy}`;
    li.appendChild(by);
    // any law can be repealed — for a price, once it has stood for 90 seconds
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'rule-x';
    x.dataset.unlock = String(now + (r.lockLeft || 0) * 1000);
    x.dataset.cost = String(r.repealCost || 0);
    x.title = r.mine ? 'Repeal your own law' : 'Pay to repeal this law';
    x.addEventListener('click', () => {
      // locked, or too dear: say so on screen instead of doing nothing
      const left = Math.max(0, Math.ceil((Number(x.dataset.unlock) - Date.now()) / 1000));
      if (left > 0) {
        return refuse(`Rule ${r.id} is locked for another ${clock(left)}.`, li);
      }
      if (me.points < r.repealCost) {
        return refuse(`Repealing Rule ${r.id} costs ${r.repealCost}. You have ${me.points}.`, li);
      }
      if (confirm(`Repeal Rule ${r.id} for ${r.repealCost} points?`)) repeal(r.id, li);
    });
    li.appendChild(x);
    ol.appendChild(li);
  }
  tickRepeal();
}

// each ✕ shows the lock countdown, then its price (greyed out if you can't afford it)
function tickRepeal() {
  const now = Date.now();
  for (const x of document.querySelectorAll('#rules .rule-x')) {
    const left = Math.max(0, Math.ceil((Number(x.dataset.unlock) - now) / 1000));
    const cost = Number(x.dataset.cost);
    const afford = me && me.points >= cost;
    x.textContent = left > 0 ? `🔒 ${clock(left)}` : `✕ ${cost} pts`;
    x.classList.toggle('locked', left > 0);
    x.classList.toggle('poor', left === 0 && !afford);
  }
}
setInterval(tickRepeal, 1000);

async function repeal(id, li) {
  try {
    const res = await post('/api/repeal', { pid: me.pid, ruleId: id });
    notice(`Rule ${id} has been repealed (−${res.price} points).`, false);
  } catch (e) {
    refuse(e.message, li);
  }
}

const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const needText = () => `A law costs ${info.cost}. You have ${me.points}.`;

// a message that can't be missed: pinned to the bottom of the screen for a few seconds
let noticeTimer = null;
function notice(text, bad = true) {
  const n = $('notice');
  n.textContent = text;
  n.className = 'notice' + (bad ? ' bad' : '');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => n.classList.add('hidden'), bad ? 5000 : 3500);
}

// why a law or a repeal didn't go through: on the screen, and under the law it's about
function refuse(text, li = null) {
  notice(text, true);
  if (!li) return;
  li.querySelector('.why')?.remove();
  const why = document.createElement('span');
  why.className = 'why';
  why.textContent = text;
  li.appendChild(why);
  setTimeout(() => why.remove(), 6000);
}

function renderColonies(colonies) {
  const box = $('colonies');
  box.replaceChildren();
  for (const c of colonies) {
    const div = document.createElement('div');
    div.className = 'colony' + (me && c.id === me.colony ? ' mine' : '');
    div.style.borderLeftColor = c.color;
    const name = document.createElement('span');
    name.textContent = `${c.name} · ${c.members} ${c.members === 1 ? 'player' : 'players'}`;
    const pts = document.createElement('b');
    pts.textContent = `${c.earned} pts`;
    div.append(name, pts);
    box.appendChild(div);
  }
}

function renderRace(board) {
  const box = $('race');
  box.replaceChildren();
  if (!board.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No one has joined yet.';
    box.appendChild(p);
    return;
  }
  board.slice(0, 15).forEach((r, i) => {
    const row = document.createElement('div');
    const mine = me && r.name === me.name && r.colony === me.colony;
    row.className = 'race-row' + (mine ? ' me' : '') + (r.running ? '' : ' idle');
    row.style.borderLeftColor = colonyOf(r.colony).color;
    const rk = document.createElement('span');
    rk.className = 'rk';
    rk.textContent = i + 1;
    const name = document.createElement('span');
    name.textContent = r.name + (mine ? ' (you)' : '');
    const pts = document.createElement('b');
    pts.textContent = `${r.points} pts`;
    const st = document.createElement('small');
    st.textContent = r.best ? `Stage ${r.best}` : 'not running';
    row.append(rk, name, pts, st);
    box.appendChild(row);
  });
}

function addFeed(item) {
  const li = document.createElement('li');
  li.textContent = item.text;
  $('feed').prepend(li);
  while ($('feed').children.length > 12) $('feed').lastChild.remove();
}

function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3500);
}

// ---------------------------------------------------------------- quick picks
function renderPicks() {
  const box = $('picks');
  PRESETS.forEach((p, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.text;
    b.addEventListener('click', () => {
      chosenPick = chosenPick === i ? null : i;
      mode = chosenPick !== null ? 'pick' : 'words';
      [...box.children].forEach((el, j) => el.classList.toggle('chosen', j === chosenPick));
      updatePreview();
    });
    box.appendChild(b);
  });
}

// ---------------------------------------------------------------- the builder
const NUMBER_EFFECTS = { gravity: 0.5, speed: 1.6, jump: 0.7, size: 1.5, wind: 1.5 };

function syncBuilder() {
  const when = $('b-when').value;
  $('b-when-sec').classList.toggle('hidden', when !== 'standstill' && when !== 'every');
  $('b-when-color').classList.toggle('hidden', when !== 'touch');
  if (when === 'touch') $('b-while').value = '';           // touching a colour already says where
  $('b-while').disabled = when === 'touch';

  const eff = $('b-effect').value;
  $('b-value').classList.toggle('hidden', !(eff in NUMBER_EFFECTS));
  $('b-color').classList.toggle('hidden', eff !== 'becomes' && eff !== 'rain');
  $('b-behaviour').classList.toggle('hidden', eff !== 'becomes');

  // a ward never lasts forever: switch "For" to seconds (1–8) when it's chosen
  // a ward needs no trigger: it comes 2.5 s into every stage and lasts 1–8 seconds
  if (eff === 'ward') {
    $('b-when').value = 'always';
    $('b-for').value = 'seconds';
    $('b-for-sec').value = String(Math.min(8, Math.max(1, Number($('b-for-sec').value) || 5)));
  }
  if (eff === 'banish' && when === 'always') $('b-when').value = 'every';
  if (eff === 'freeze') {
    if ($('b-when').value === 'always') { $('b-when').value = 'every'; $('b-when-sec').value = '20'; }
    $('b-for').value = 'seconds';
    $('b-for-sec').value = String(Math.min(5, Math.max(1, Number($('b-for-sec').value) || 3)));
  }
  $('b-when-sec').classList.toggle('hidden', !['standstill', 'every'].includes($('b-when').value));
  $('b-for-sec').classList.toggle('hidden', $('b-for').value !== 'seconds');
}

function buildRule() {
  const whenSel = $('b-when').value;
  let when = whenSel;
  if (whenSel === 'standstill' || whenSel === 'every') when = `${whenSel}:${Number($('b-when-sec').value) || 3}`;
  if (whenSel === 'touch') when = `touch:${$('b-when-color').value}`;

  const eff = $('b-effect').value;
  const doo = {};
  if (eff in NUMBER_EFFECTS) doo[eff] = Number($('b-value').value);
  else if (eff === 'becomes') doo.becomes = { [$('b-color').value]: $('b-behaviour').value };
  else if (eff === 'rain') doo.rain = $('b-color').value;
  else if (eff.startsWith('spawn-')) doo.spawn = eff.slice(6);
  else doo[eff] = true;

  const target = eff === 'becomes' ? 'tiles'
    : ['wind', 'dark', 'fog', 'invert', 'banish', 'rain'].includes(eff) || eff.startsWith('spawn-') ? 'world' : 'runner';
  const dur = $('b-for').value === 'seconds' ? Number($('b-for-sec').value) || 5 : 'permanent';
  const rule = { text: $('b-text').value.trim(), when, target, do: doo, for: dur };
  if ($('b-who').value !== 'all') rule.who = $('b-who').value;
  const where = $('b-while').value;
  if (where) rule.while = where.startsWith('zone:') ? where : `on:${where}`;
  return rule;
}

function currentRule() {
  if (mode === 'pick' && chosenPick !== null) return { ...PRESETS[chosenPick] };
  if (mode === 'words') return readLaw($('w-text').value).rule;
  return buildRule();
}

// how the game read the words, shown under the box
function updateWordsReading() {
  const el = $('w-read');
  const text = $('w-text').value.trim();
  if (!text) {
    el.textContent = 'Write it however you like. The game will show how it reads it before you submit.';
    el.className = 'w-read';
    return;
  }
  const read = readLaw(text);
  if (!read.rule) {
    el.textContent = read.hint;
    el.className = 'w-read bad';
    return;
  }
  const check = validateRule(read.rule);
  const parts = [...read.understood];
  if (check.ok && check.rule.for === 'permanent' && read.rule.for !== 'permanent' && !read.rule.do.ward) {
    parts[parts.length - 1] = 'forever (a law with no "when" can\'t time out: add "every 10 seconds" or "when you jump" to make it come and go)';
  }
  el.textContent = 'The game reads this as: ' + parts.join(' → ') + (check.ok ? '' : `. ${check.errors[0]}`);
  el.className = check.ok ? 'w-read good' : 'w-read bad';
}

function updatePreview() {
  $('words').style.opacity = mode === 'words' ? 1 : 0.5;
  $('builder').style.opacity = mode === 'builder' ? 1 : 0.5;
  updateWordsReading();
  const rule = currentRule();
  $('preview').textContent = rule ? JSON.stringify(rule, null, 1) : '';
}

// effect choice → sensible default value
$('b-effect').addEventListener('change', () => {
  const eff = $('b-effect').value;
  if (eff in NUMBER_EFFECTS) $('b-value').value = NUMBER_EFFECTS[eff];
});

for (const id of ['b-text', 'b-when', 'b-when-sec', 'b-when-color', 'b-while', 'b-effect', 'b-value', 'b-color', 'b-behaviour', 'b-who', 'b-for', 'b-for-sec']) {
  $(id).addEventListener('input', () => {
    if (chosenPick !== null) {
      chosenPick = null;
      [...$('picks').children].forEach((el) => el.classList.remove('chosen'));
    }
    mode = 'builder';
    syncBuilder();
    updatePreview();
  });
}

$('w-text').addEventListener('input', () => {
  if (chosenPick !== null) {
    chosenPick = null;
    [...$('picks').children].forEach((el) => el.classList.remove('chosen'));
  }
  mode = 'words';
  updatePreview();
});
$('w-text').addEventListener('focus', () => {
  if (mode !== 'words' && $('w-text').value.trim()) { mode = 'words'; chosenPick = null; updatePreview(); }
});

// ---------------------------------------------------------------- propose
async function propose() {
  const s = $('propose-status');
  if (me.points < info.cost) {
    s.textContent = '';                   // the line under the button already says it
    return notice('Not enough points. ' + needText());
  }
  const rule = currentRule();
  if (!rule) {
    s.textContent = $('w-text').value.trim() ? 'The game can\'t read a law in those words yet: see the hint above.' : 'Write a law first, or pick one.';
    s.className = 'status bad';
    return;
  }
  if (!rule.text) {
    s.textContent = 'Write how your law will be announced.';
    s.className = 'status bad';
    return;
  }
  // check it here first, so obviously broken laws don't cost a trip to the Arbiter
  const check = validateRule(rule);
  if (!check.ok) {
    s.textContent = 'Not a valid law: ' + check.errors.join(' ');
    s.className = 'status bad';
    return;
  }
  try {
    // the server judges at once and answers with the verdict
    const res = await post('/api/propose', { pid: me.pid, rule });
    onVerdict({ ok: res.ok, ruleId: res.ruleId, errors: res.errors || [], overrules: res.overrules || [] });
    if (res.ok) {
      $('w-text').value = '';
      updatePreview();
    }
  } catch (e) {
    s.textContent = e.message;
    s.className = 'status bad';
    notice(e.message);
  }
}

// ---------------------------------------------------------------- inside the run (laws drawer)
// play.html opens this page in a drawer while your run is paused: "Enter the Culling" closes it.
const EMBEDDED = new URLSearchParams(location.search).has('embed') && window.parent !== window;
function setupEmbedded() {
  if (!EMBEDDED) return;
  document.body.classList.add('embedded');
  const run = $('run-btn');
  run.textContent = 'Back to the run';
  run.addEventListener('click', (e) => {
    e.preventDefault();
    window.parent.postMessage({ type: 'laws:close' }, location.origin);
  });
}

// ---------------------------------------------------------------- start
async function start() {
  setupEmbedded();
  info = await fetch('/api/info').then((r) => r.json()).catch(() => info);
  renderPicks();
  syncBuilder();
  updatePreview();
  $('join-btn').addEventListener('click', join);
  $('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('code').focus(); });
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
  $('propose-btn').addEventListener('click', propose);
  $('room-new').addEventListener('click', startRoom);
  $('room-copy').addEventListener('click', copyRoom);
  $('room-share').addEventListener('click', shareRoom);
  $('room-leave').addEventListener('click', leaveRoom);
  $('room-url').addEventListener('focus', (e) => e.target.select());
  if (recall('laws-room-ended')) setTimeout(() => notice('That private game has ended. You\'re back in the public game.'), 300);
  if (LINK_ROOM) $('join-btn').textContent = 'Enter the private game';

  const pid = loadPid();
  if (pid) {
    const res = await fetch(`/api/me?pid=${encodeURIComponent(pid)}`).catch(() => null);
    if (res && res.ok) {
      let data = await res.json();
      // opened a private game's link on a phone that's already signed in: go straight in
      if (LINK_ROOM && data.player.room !== LINK_ROOM.toLowerCase()) {
        try {
          data = await post('/api/room/enter', { pid, room: LINK_ROOM });
          markEntered();
        } catch (e) {
          setTimeout(() => notice(e.message), 300);
        }
      }
      forgetLinkRoom();
      if (LINK_ROOM && data.player.room) { enter(data); return; }
      // already through the gate this visit (e.g. back from running): skip the welcome card
      if (enteredThisVisit()) enter(data);
      else showWelcome(data);
    } else if (res && res.status === 404) {
      forgetPid();                        // this phone's runner is gone (e.g. the save was deleted)
    }
  }
}

start();
