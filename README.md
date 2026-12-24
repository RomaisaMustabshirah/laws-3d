# Laws

A 3D runner where the players write the rules. Everyone runs the same endless course on their own phone or
laptop, and anyone can spend points on a law that changes the world for all of them at once: red turns to
lava, gravity doubles, a wraith starts hunting the runners. You're bound by your own laws too.

It started from [Crowdcast](https://github.com/jhanliufu-personal/Crowdcast) and the Culling Game in
*Jujutsu Kaisen*.

Laws is only played live, everyone in the same world. Join at https://playlaws.onrender.com/join
More about it: https://romaisamustabshirah.github.io/laws-3d/

## How a game goes

You enter with a name and a secret code you choose. Names are unique, and on another phone your name and
code bring your progress back. You start with 20 points.

Then you run. Every stage ends at a stone gate, and stages get harder forever. Writing a law costs 20 points.
You can type it in plain words ("Every 10 seconds, red turns to lava for 5 seconds"), pick a ready-made one,
or build it step by step. The server (the Arbiter) reads it, refuses it if it would make the game
unplayable, and otherwise every runner's world changes at once.

| | Points |
|---|---|
| Start | 20 |
| Write a law | −20 |
| Clear a stage | 10 + the new stage number, up to 50 |
| Your law kills another runner | +10 |
| Your ward saves another runner | +5 |
| Someone dies on your colony's island | +2 each |
| Repeal your own law / someone else's | −10 / −30 |

A new law is locked for 90 seconds before anyone can repeal it, and a repealed law can't be written again
for 2 minutes. When a player leaves (no page of theirs open for 20 seconds), their laws are lifted.

Other runners on your stage show up as ghosts in their colony's colour, with their names over their heads.

## Private games

On the laws page, *Play with friends privately* opens a private game and gives you a link like
`…/join?room=k7qp-m3xd-9hta` to send. Only people with the link can get in. It's its own world: its own laws,
standings and ghosts, and everyone starts there with 20 points at Stage 1. Your public points aren't touched.

A private game is temporary. Once nobody has been in it for 2 minutes it ends, and everything in it (points,
stages, laws) is gone. The 2 minutes are there so you can switch apps to send the link without it ending.
Up to 30 players fit in one.

## Laws that can't break the game

Laws can be deadly but never unplayable:

- Every island has golden seal stones that no law can touch, so even with every colour turned to lava you
  can cross by jumping seal to seal. They only come out when an island needs them, so a bouncy or icy
  island is the same all over. An autopilot checks stages 1 to 40 this way.
- The start and the gate are sanctuaries.
- A law that kills can't fire on something you can't avoid (always, on a timer, on every jump or landing).
  Touching a colour or standing still are fine, because you can dodge those.
- However laws stack, a jump always clears the widest gap.
- Gravity can only flip for a while, not forever.

Laws can be aimed and conditional too: "The leader's gravity doubles", "Teal runners are slower",
"Everyone but me jumps lower", "Jumping while on red kills you", "Standing on blue for 2 seconds makes you
fly". Every phone runs its own world, so a law aimed at the leader only changes the leader's. Safe ground
(the start, the gate, seal stones) never counts as standing on a colour, so those laws can always be escaped.

Two more kinds of trouble:

- **Lava rain** ("It rains lava on blue"): blobs of lava fall on that colour's islands. A glowing mark shows
  where each will land about a second before it does, none ever lands on a seal stone, and a ward burns
  them away.
- **Freezing a territory** ("Every 20 seconds, everyone in Teal territory freezes for 3 seconds"): whoever is
  standing there can't move or jump, and glows icy blue. A freeze lasts at most 5 seconds, needs a "when",
  and leaves at least 3 free seconds in between. Territory laws can't kill or send home, since everyone has
  to cross every territory.

Blessings help everyone instead: a ward (2.5 seconds into every stage, no law can kill you for a few
seconds), banishing every spirit, or turning a cursed colour back into plain ground.

Names and law text go through a word filter (English and Roman Urdu) before anyone sees them.

## Controls

| | |
|---|---|
| W/S or ↑/↓ | run forward, back |
| A/D or ←/→ | turn |
| Space | jump |
| P or Esc | pause |
| L | laws |
| M | sound on/off |
| scroll, +/− | zoom |
| R | restart the stage |
| F | full screen (big screen) |
| J | big QR code (big screen) |

On a phone: drag on the left half to move, tap JUMP on the right, pinch to zoom.

## Running it yourself

You only need [Node.js](https://nodejs.org) 20 or newer (`winget install OpenJS.NodeJS.LTS` on Windows).

```
node server.js
```

It prints two addresses. `http://localhost:8000` on your computer is the big screen: the course, the QR
code, the leaderboard and the host controls (write laws for free, repeal anything, clear the rulebook, start
a new game). Players on the same Wi-Fi open the other address, or scan the QR code. Progress is saved in
`saves/players.json`.

If phones can't connect, set your Wi-Fi to Private in Windows and allow port 8000:

```
netsh advfirewall firewall add rule name="Laws game" dir=in action=allow protocol=TCP localport=8000 profile=private
```

For players on other networks without hosting it, `node server.js --online` opens a free Cloudflare link
(install it once with `winget install --id Cloudflare.cloudflared`). The link changes every time.

## Hosting it online

The live game runs on Render's free plan, set up from `render.yaml` (New → Blueprint, pick this repo). It
needs two environment variables:

- `LAWS_HOST_KEY`: a password for the big screen, opened at `https://<address>/?host=<password>`
- `DATABASE_URL`: a Postgres connection string. I use Neon's free plan (region AWS US West 2, next to
  Render). Without it, Render forgets everyone's progress whenever the server sleeps.

If the game ever moves to a new address, set `LAWS_MOVED_TO=https://<new address>` on the old service and
remove its `DATABASE_URL`: every old link then redirects to the new one.

The server creates its own tables. Free servers sleep after 15 minutes with nobody on, and the first person
to open the link waits up to a minute while it wakes.

The website (`site/`) is published to GitHub Pages by `.github/workflows/pages.yml`. It's only the front
page: the game itself is played on the server. Opened anywhere without a server, the game points to the live
one instead.

## The Android app

The app is the live game in a Trusted Web Activity: a thin Android shell that opens the site full screen,
with no browser bar. The site is installable on its own too (`manifest.webmanifest`, `sw.js`), so on any
phone "Add to Home Screen" works.

To let the app open without a browser bar, the site has to vouch for it. Two more variables on Render do that,
served at `/.well-known/assetlinks.json`:

- `LAWS_ANDROID_PACKAGE`: the app's package name
- `LAWS_ANDROID_SHA256`: the signing key's SHA-256 fingerprint from Play Console (App integrity → App
  signing). Several can be listed, separated by commas.

Players can delete their name and progress at `/privacy`.

## Writing laws as data

Under the plain words, every law is a small piece of data:

```json
{ "text": "Every jump costs you a part of yourself.", "when": "jump", "target": "runner",
  "do": { "size": 0.85 }, "for": "permanent" }
```

- `when`: `always`, `jump`, `land`, `standstill:<sec>`, `touch:<color>`, `every:<sec>`
- `do`: `gravity`, `speed`, `jump`, `size` (multipliers), `wind`, `reverse`, `dark`, `fog`, `invert`, `kill`,
  `restart`, `becomes: { <color>: solid | lava | bouncy | ice | ghost | drift }`,
  `spawn: wraith | spitter | sentinel`, `ward`, `banish`, `rain: <color>`, `freeze`
- `for`: `permanent` (as long as the law stands) or 0.5 to 30 seconds
- `who` (optional): `all`, `leader`, `colony:0` / `1` / `2` (Amber, Violet, Teal), `others` (everyone but the author)
- `while` (optional): `on:<color>` (standing on that colour) or `zone:0` / `1` / `2` (in that territory)
- colours: gray, red, blue, green

Laws are only ever data. Nothing a player writes runs as code. `validateRule()` in `js/rules.js` checks
each one on the phone and again on the server.

## Files

```
server.js       the server and the Arbiter
store.js        saving: a file on a laptop, Postgres online
filter.js       the word filter
index.html      the big screen
join.html       entering, and the laws page
play.html       your run
manifest.webmanifest, sw.js   what makes it installable as an app
site/           the website, the privacy page and the app icons
js/
  main.js       game loop, camera, HUD, pause
  world.js      the 3D scene
  level.js      stages, hand-made and generated
  runner.js     movement and collisions
  hero.js       the hooded runner
  ghosts.js     other runners on your stage
  rain.js       lava rain
  enemies.js    cursed spirits
  rules.js      what a law can be, and the rule engine
  words.js      reading laws written in plain words
  sound.js      every sound, made with Web Audio
  phone.js      the laws page
  crowd.js      the big screen's link to the server
  player-link.js  your run's link to the server
  live.js       live updates (streaming, or asking every second)
  touch.js      thumbstick and jump button
vendor/         Three.js, a QR code library, fonts
```

Three.js and qrcode-generator are MIT licensed. The fonts, Yuji Syuku and Shippori Mincho, are under the SIL
Open Font License (see `vendor/fonts`).

Laws is an unofficial fan project, not connected to *Jujutsu Kaisen* or its publishers.
