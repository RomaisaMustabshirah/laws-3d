// crowd.js — the game screen's link to server.py: QR code, colonies, proposals, points.
//
// The game is the authority. Phones send proposals to the server, the server passes them here,
// the rule engine judges them, and the verdict goes back. Points are kept by the server.

import qrcode from '../vendor/qrcode.mjs';
import { LAW_LOCK_SECONDS } from './rules.js';
import { openLive } from './live.js';

// On a hosted server the big screen opens with its password: https://…/?host=KEY.
// Kept for this tab, so a refresh (or a cleaned-up address bar) still works.
const HOST_KEY = (() => {
  const fromUrl = new URLSearchParams(location.search).get('host');
  try {
    if (fromUrl) sessionStorage.setItem('laws-host-key', fromUrl);
    return fromUrl || sessionStorage.getItem('laws-host-key') || '';
  } catch (e) {
    return fromUrl || '';
  }
})();

export class Crowd {
  // onProposal(rule, author) must return the engine's result: { ok, errors, rule, overrules }
  // onRepeal(id, by) → { ok, error } · onNewGame() · onRestore(rules) · onLift(pid, name)
  constructor({ onProposal, onRepeal, onNewGame, onRestore, onLift }) {
    this.h = { onRestore, onLift };
    this.onProposal = onProposal;
    this.onRepeal = onRepeal;
    this.onNewGame = onNewGame;
    this.online = false;
    this.raceActive = false;      // phones are running: the big screen's own runner is just practice
    this.colonies = [];
    this.players = [];
    this.joinUrl = '';

    this.el = {
      status: document.getElementById('crowd-status'),
      qr: document.getElementById('qr'),
      url: document.getElementById('join-url'),
      scores: document.getElementById('colony-scores'),
      feed: document.getElementById('crowd-feed'),
      big: document.getElementById('big-qr'),
      bigCode: document.getElementById('big-qr-code'),
      bigUrl: document.getElementById('big-qr-url'),
      newGame: document.getElementById('new-game'),
      race: document.getElementById('race-board'),
    };
    this.el.newGame.addEventListener('click', () => {
      this.onNewGame();
      this.post('/api/host/reset', {});
    });
    this.connect();
  }

  async connect() {
    try {
      const res = await fetch('/api/info');
      if (!res.ok) throw new Error('no crowd server');
      const info = await res.json();
      this.colonies = info.colonies;
      this.joinUrl = info.joinUrl;
      this.cost = info.cost;
      this.drawQR();
    } catch (e) {
      this.setStatus(/\.github\.io$/.test(location.hostname)
        ? 'Solo mode: write laws yourself in the Arbiter below. Playing with friends needs the game server: see the Laws website.'
        : 'Offline — start the game with  python server.py  to let phones join.', false);
      return;
    }

    this.setStatus('Connecting to the server…', false);
    openLive({ role: 'host', host: HOST_KEY || null }, (msg) => {
      if (!this.online) this.setStatus(`Online · a law costs ${this.cost} points`, true);
      this.handle(msg);
    });
  }

  setStatus(text, online) {
    this.online = online;
    this.el.status.textContent = text;
    this.el.status.className = online ? 'good' : 'bad';
  }

  drawQR() {
    const qr = qrcode(0, 'M');
    qr.addData(this.joinUrl);
    qr.make();
    // dark modules on a white quiet zone so every phone camera can read it
    this.el.qr.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 3, scalable: true });
    this.el.bigCode.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 3, scalable: true });
    this.el.url.textContent = this.joinUrl;
    this.el.url.href = this.joinUrl;
    this.el.bigUrl.textContent = this.joinUrl;
  }

  toggleBigQR() {
    if (!this.joinUrl) return;
    this.el.big.classList.toggle('show');
  }

  // ---------------------------------------------------------------- incoming
  handle(msg) {
    if (msg.type === 'hello') {
      this.players = msg.players;
      this.renderScores(msg.colonies);
      (msg.feed || []).forEach((item) => this.addFeed(item));
      this.renderRace(msg.race || []);
      // the big screen was refreshed: bring back the laws the server still holds
      if (msg.rulebook && msg.rulebook.length && this.h.onRestore) this.h.onRestore(msg.rulebook);
    }
    // a player left the game: their laws are lifted
    if (msg.type === 'lift' && this.h.onLift) this.h.onLift(msg.pid, msg.name);
    if (msg.type === 'race') this.renderRace(msg.board);
    if (msg.type === 'scores') {
      this.players = msg.players;
      this.renderScores(msg.colonies);
    }
    if (msg.type === 'feed') this.addFeed(msg.item);
    if (msg.type === 'proposal') this.judge(msg);
    if (msg.type === 'repeal') {
      // a player wants to repeal their own law: the game checks the lock, then answers them
      const res = this.onRepeal(msg.ruleId, msg.by);
      this.post('/api/host/repeal_result', { pid: msg.by.pid, ruleId: msg.ruleId, ok: res.ok, error: res.error || '' });
    }
  }

  judge(msg) {
    const result = this.onProposal(msg.rule, msg.author);
    this.post('/api/host/verdict', {
      proposalId: msg.id,
      ok: result.ok,
      errors: result.errors || [],
      ruleId: result.ok ? result.rule.id : null,
      text: result.ok ? result.rule.text : '',
      overrules: result.overrules || [],
    });
  }

  // ---------------------------------------------------------------- outgoing
  async post(path, body) {
    if (!this.online) return null;
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(HOST_KEY ? { 'X-Laws-Host': HOST_KEY } : {}) },
        body: JSON.stringify(body),
      });
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  awardColony(colony, amount, reason) {
    return this.post('/api/host/award', { colony, amount, reason });
  }

  // reason: what the player sees on their phone · publicText: what everyone sees in the feed
  awardPlayer(pid, amount, reason, publicText) {
    return this.post('/api/host/award', { pid, amount, reason, public: publicText });
  }

  nextRound() {
    return this.post('/api/host/round', {});
  }

  // Every phone runs its own course under the same laws, so they get the full rules.
  // The author's pid goes to the server only (it pays them); the server never re-broadcasts it.
  // overruled: Map(ruleId → { by }) from the engine.
  pushRulebook(rules, overruled) {
    const list = rules.map((r) => ({
      id: r.id,
      text: r.text,
      when: r.when,
      target: r.target,
      do: r.do,
      for: r.for,
      author: r.author ? { pid: r.author.pid, name: r.author.name, colony: r.author.colony } : null,
      overruledBy: overruled.has(r.id) ? overruled.get(r.id).by : null,
      lockLeft: Math.max(0, Math.ceil(LAW_LOCK_SECONDS - (Date.now() - r.addedAt) / 1000)),
    }));
    return this.post('/api/host/rulebook', { rules: list });
  }

  colonyName(id) {
    const c = this.colonies.find((x) => x.id === id);
    return c ? c.name : '';
  }

  // ---------------------------------------------------------------- drawing
  renderScores(colonies) {
    const box = this.el.scores;
    box.replaceChildren();
    for (const c of colonies) {
      const row = document.createElement('div');
      row.className = 'colony-row';
      row.style.borderLeftColor = c.color;
      const name = document.createElement('span');
      name.textContent = `${c.name} · ${c.members}`;
      const pts = document.createElement('b');
      pts.textContent = `${c.earned} pts`;
      row.append(name, pts);
      box.appendChild(row);
    }
  }

  // The live race: every phone's runner, best stage first.
  renderRace(board) {
    this.raceActive = board.some((r) => r.running);
    const box = this.el.race;
    if (!box) return;
    box.replaceChildren();
    if (!board.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'No one has joined yet. Scan the code to join.';
      box.appendChild(p);
      return;
    }
    const top = Math.max(...board.map((r) => r.points), 1);
    board.slice(0, 12).forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'race-row' + (r.running ? '' : ' idle');
      const c = this.colonies.find((x) => x.id === r.colony);
      const rank = document.createElement('span');
      rank.className = 'race-rank';
      rank.textContent = i + 1;
      const name = document.createElement('span');
      name.className = 'race-name';
      name.textContent = r.name;
      if (c) name.style.color = c.color;
      const bar = document.createElement('span');
      bar.className = 'race-bar';
      const fill = document.createElement('span');
      fill.style.width = `${(Math.max(0, r.points) / top) * 100}%`;
      if (c) fill.style.background = c.color;
      bar.appendChild(fill);
      const pts = document.createElement('b');
      pts.textContent = `${r.points} pts`;
      const stage = document.createElement('small');
      stage.textContent = r.best ? `Stage ${r.best}` : '—';
      row.append(rank, name, bar, pts, stage);
      box.appendChild(row);
    });
  }

  addFeed(item) {
    const li = document.createElement('li');
    li.textContent = item.text;
    const c = this.colonies.find((x) => x.id === item.colony);
    if (c) li.style.borderLeftColor = c.color;
    this.el.feed.prepend(li);
    while (this.el.feed.children.length > 8) this.el.feed.lastChild.remove();
  }
}
