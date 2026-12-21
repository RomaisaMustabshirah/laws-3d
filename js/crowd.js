// crowd.js — the big screen's link to the server: QR code, leaderboard, colonies, feed, the rulebook,
// and the host's moderator actions (write a law, repeal any law, clear the rulebook, new game).
//
// The server is the Arbiter: it judges every law and keeps every point. The big screen shows the game
// and sends the host's actions; it's optional, the game runs without it.

import qrcode from '../vendor/qrcode.mjs';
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
  // onRulebook(rules, gone): the server's rulebook · onNewGame(): everything was reset
  constructor({ onRulebook, onNewGame, onOffline }) {
    this.h = { onRulebook, onNewGame, onOffline };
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
      if (!this.online) { this.h.onNewGame(); return; }
      if (confirm('Start a new game? Everyone goes back to 20 points and every law is forgotten.')) {
        this.post('/api/host/reset', {});
      }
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
      // the host can run too: the name board opens in a new tab, the big screen keeps going here
      document.getElementById('play-here').hidden = false;
      document.getElementById('join-label').textContent = info.online
        ? 'Anyone, anywhere joins at' : 'Phones on the same Wi-Fi join at';
    } catch (e) {
      this.setStatus(/\.github\.io$/.test(location.hostname)
        ? 'Solo mode: write laws yourself in the Arbiter below. Playing with friends needs the game server: see the Laws website.'
        : 'Offline: start the server with  node server.js  to let players join.', false);
      if (this.h.onOffline) this.h.onOffline();
      return;
    }

    this.setStatus('Connecting to the server…', false);
    openLive({ role: 'host', host: HOST_KEY || null }, (msg) => {
      if (!this.online) this.setStatus(`Online. The server judges every law; a law costs ${this.cost} points.`, true);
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
    }
    if (msg.type === 'rulebook') this.h.onRulebook(msg.rules || [], msg.gone || []);
    if (msg.type === 'newgame') this.h.onNewGame();
    if (msg.type === 'race') this.renderRace(msg.board);
    if (msg.type === 'scores') {
      this.players = msg.players;
      this.renderScores(msg.colonies);
    }
    if (msg.type === 'feed') this.addFeed(msg.item);
  }

  // ---------------------------------------------------------------- the host's actions
  // Each returns what the Arbiter panel shows: { ok, rule: { id }, overrules, errors } / { ok, error }.
  async writeLaw(rule) {
    const res = await this.post('/api/host/law', { rule });
    if (!res) return { ok: false, errors: ['The server didn\'t answer.'] };
    return res.ok ? { ok: true, rule: { id: res.ruleId }, overrules: res.overrules || [] } : { ok: false, errors: res.errors || [] };
  }

  async repealLaw(id) {
    const res = await this.post('/api/host/repeal', { ruleId: id });
    return res || { ok: false, error: 'The server didn\'t answer.' };
  }

  async clearLaws() {
    const res = await this.post('/api/host/clear', {});
    return res || { ok: false, error: 'The server didn\'t answer.' };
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

  nextRound() {
    return this.post('/api/host/round', {});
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
