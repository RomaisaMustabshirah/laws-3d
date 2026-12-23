// store.js — where the server keeps progress: players (name, points, deepest stage, colony)
// and the rulebook.
//
//   No DATABASE_URL (your laptop): a file, saves/players.json. Nothing to install.
//   DATABASE_URL set (online, e.g. Render + Neon): a Postgres database, so progress survives the
//   server sleeping and every redeploy. Needs the `pg` package, which Render installs with `npm install`.
//
// The server keeps everything in memory while it runs and hands this module a snapshot every few seconds;
// only the players whose numbers changed are written.

import fs from 'node:fs';
import path from 'node:path';

export async function openStore({ saveFile, databaseUrl = process.env.DATABASE_URL, log = console.log }) {
  return databaseUrl ? openPostgres(databaseUrl, log) : openFile(saveFile, log);
}

// ---------------------------------------------------------------- a file (laptop)
function openFile(saveFile, log) {
  return {
    kind: 'file',
    where: 'saves/players.json',
    async load() {
      try {
        if (!fs.existsSync(saveFile)) return { players: [], rulebook: [] };
        const saved = JSON.parse(fs.readFileSync(saveFile, 'utf8'));
        return { players: saved.players || [], rulebook: saved.rulebook || [] };
      } catch (e) {
        log(`  couldn't read ${saveFile} (${e.message}); starting fresh`);
        return { players: [], rulebook: [] };
      }
    },
    async save(snapshot) {
      fs.mkdirSync(path.dirname(saveFile), { recursive: true });
      const tmp = saveFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 2, ...snapshot }, null, 1));
      fs.renameSync(tmp, saveFile);       // never leaves a half-written file behind
    },
    async close() {},
  };
}

// ---------------------------------------------------------------- Postgres (online)
const SCHEMA = `
  create table if not exists laws_players (
    pid        text primary key,
    name_key   text not null unique,      -- the name in lower case: no two runners share one
    email      text unique,               -- lower case; optional
    data       jsonb not null,            -- points, stage, best, code, colony…
    updated_at timestamptz not null default now()
  );
  create table if not exists laws_state (
    key   text primary key,
    value jsonb not null
  );
`;

function poolConfig(databaseUrl) {
  // Neon's strings end in ?sslmode=require&channel_binding=require; pg wants those as options instead
  const u = new URL(databaseUrl);
  const sslmode = u.searchParams.get('sslmode');
  const binding = u.searchParams.get('channel_binding');
  u.searchParams.delete('sslmode');
  u.searchParams.delete('channel_binding');
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  const ssl = sslmode === 'disable' || (local && !sslmode) ? false : { rejectUnauthorized: true };
  return {
    connectionString: u.toString(),
    ssl,
    enableChannelBinding: binding === 'require' || binding === 'prefer',
    max: 3,
    idleTimeoutMillis: 30_000,        // Neon sleeps after a few idle minutes; reconnect when needed
    connectionTimeoutMillis: 20_000,  // waking a sleeping Neon database takes a moment
  };
}

async function openPostgres(databaseUrl, log) {
  let pg;
  try {
    ({ default: pg } = await import('pg'));
  } catch (e) {
    throw new Error('DATABASE_URL is set but the pg package is missing: run `npm install` first.');
  }
  const pool = new pg.Pool(poolConfig(databaseUrl));
  pool.on('error', (e) => log(`  database connection dropped (${e.message}); it reconnects on the next save`));

  // the first connection may have to wake the database: try a few times before giving up
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query(SCHEMA);
      break;
    } catch (e) {
      if (attempt >= 5) throw new Error(`can't reach the database: ${e.message}`);
      log(`  database not ready (${e.message}); trying again…`);
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }

  let savedPlayers = new Map();   // pid → JSON as last written
  let savedRules = '';
  const host = new URL(databaseUrl).hostname;

  return {
    kind: 'postgres',
    where: `the database (${host.split('.')[0]})`,
    async load() {
      const { rows } = await pool.query('select data from laws_players');
      const rule = await pool.query(`select value from laws_state where key = 'rulebook'`);
      const players = rows.map((r) => r.data);
      const rulebook = rule.rows[0]?.value || [];
      savedPlayers = new Map(players.map((p) => [p.pid, JSON.stringify(p)]));
      savedRules = JSON.stringify(rulebook);
      return { players, rulebook };
    },
    async save({ players, rulebook }) {
      const changed = [];
      const now = new Map();
      for (const p of players) {
        const text = JSON.stringify(p);
        now.set(p.pid, text);
        if (savedPlayers.get(p.pid) !== text) changed.push(p);
      }
      const removed = [...savedPlayers.keys()].filter((pid) => !now.has(pid));
      const rulesText = JSON.stringify(rulebook);
      if (!changed.length && !removed.length && rulesText === savedRules) return;

      const client = await pool.connect();
      try {
        await client.query('begin');
        if (removed.length) await client.query('delete from laws_players where pid = any($1)', [removed]);
        // one statement for every changed runner
        for (let i = 0; i < changed.length; i += 200) {
          const batch = changed.slice(i, i + 200);
          const values = [];
          const params = [];
          batch.forEach((p, j) => {
            values.push(`($${j * 4 + 1}, $${j * 4 + 2}, $${j * 4 + 3}, $${j * 4 + 4}::jsonb, now())`);
            params.push(p.pid, String(p.name).normalize('NFKC').toLocaleLowerCase(), p.email || null, JSON.stringify(p));
          });
          await client.query(
            `insert into laws_players (pid, name_key, email, data, updated_at) values ${values.join(', ')}
             on conflict (pid) do update set name_key = excluded.name_key, email = excluded.email,
               data = excluded.data, updated_at = excluded.updated_at`, params);
        }
        if (rulesText !== savedRules) {
          await client.query(
            `insert into laws_state (key, value) values ('rulebook', $1::jsonb)
             on conflict (key) do update set value = excluded.value`, [rulesText]);
        }
        await client.query('commit');
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      for (const p of changed) savedPlayers.set(p.pid, now.get(p.pid));
      for (const pid of removed) savedPlayers.delete(pid);
      savedRules = rulesText;
    },
    async close() {
      await pool.end().catch(() => {});
    },
  };
}
