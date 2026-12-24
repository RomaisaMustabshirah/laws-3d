// player-link.js — a phone runner's link to the server (server.js).
// Receives the shared rulebook and the race board; reports this runner's stage and deaths.

import { openLive } from './live.js';

export class PlayerLink {
  // handlers: onRulebook(rules), onRace(board), onMe(player), onAward(text), onNewGame(), onFeed(item)
  constructor(handlers) {
    this.h = handlers;
    this.me = null;
    this.pid = null;
    try { this.pid = localStorage.getItem('laws-pid'); } catch (e) { /* private mode */ }
  }

  // Returns the player, or null if this phone hasn't joined (the page should send them to join first).
  async start() {
    if (!this.pid) return null;
    const res = await fetch(`/api/me?pid=${encodeURIComponent(this.pid)}`).catch(() => null);
    if (!res || !res.ok) return null;
    const data = await res.json();
    this.me = data.player;
    this.h.onMe(this.me);
    this.h.onRulebook(data.rulebook || []);
    this.h.onRace(data.race || []);
    this.listen();
    return this.me;
  }

  listen() {
    if (this.live) this.live.close();
    this.live = openLive({ pid: this.pid }, (msg) => {
      if (msg.type === 'you') { this.me = msg.player; this.h.onMe(this.me); }
      if (msg.type === 'rulebook') this.h.onRulebook(msg.rules, msg.gone || []);
      if (msg.type === 'race') this.h.onRace(msg.board);
      if (msg.type === 'award') this.h.onAward(`${msg.reason}  +${msg.amount}`);
      if (msg.type === 'newgame') this.h.onNewGame();
      if (msg.type === 'feed') this.h.onFeed(msg.item);
      if (msg.type === 'ghosts' && this.h.onGhosts) this.h.onGhosts(msg.stage, msg.list);
      if (msg.type === 'deleted') {                  // this name was deleted: back to the start
        try { localStorage.removeItem('laws-pid'); } catch (e) { /* private mode */ }
        location.href = '/join';
        return;
      }
      if (msg.type === 'room') location.reload();     // moved into another game: start the run again in it
    });
  }

  post(path, body) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pid: this.pid, ...body }),
    }).then((r) => r.json()).catch(() => null);
  }

  // where this runner is, for the ghosts on other screens (a few times a second)
  reportPos(stage, pos, heading) {
    const r = (v) => Math.round(v * 100) / 100;
    return this.post('/api/run/pos', { stage, x: r(pos[0]), y: r(pos[1]), z: r(pos[2]), h: r(heading) });
  }

  reportStage(stage) {
    return this.post('/api/run/progress', { stage });
  }

  // colony: whose island it fell on · ruleId: the law that killed it, if one did
  reportDeath(colony, ruleId) {
    return this.post('/api/run/death', { colony, ruleId });
  }

  // a blessing (ward) just saved this runner: its author earns a little
  reportSaved(ruleId) {
    return this.post('/api/run/saved', { ruleId });
  }
}
