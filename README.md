# LAWS

*A world governed by rules its player did not write.*

A 3D race through endless floating ruins, played in the browser on phones and laptops. Everyone runs
the course on their own screen, and everyone can spend points to write **laws** that change the world for
every runner at once: red is lava, gravity doubles, a wraith hunts the runners. Laws stack, interact and
get exploited. They can also be **repealed** (for a price), **overruled** by a newer law, and they're
**lifted** when their author leaves the game.

The **Arbiter** is the game server. It reads every law (written in plain words, picked from a list, or built
step by step), refuses laws that would make the game unplayable, and accepts the rest on the spot.

**Play with friends:** https://laws-x3nm.onrender.com/join · **Play solo / about:** https://romaisamustabshirah.github.io/laws-3d/

## Status

| Part | What | State |
|---|---|---|
| Course | 3D runner in Three.js; endless generated stages; seal stones keep every stage winnable | ✅ |
| Laws | Rule engine; triggers, stacking, overrules; cursed spirits; blessings (wards, banishing) | ✅ |
| Writing laws | In your own words, quick picks, or step by step; unplayable laws refused | ✅ |
| Crowd | Join by QR or link, colonies, points, repeals, leaderboard, pause | ✅ |
| Server | The server is the Arbiter; online link (Cloudflare) or hosting (Render); progress and laws saved | ✅ |
| Website | Front page on GitHub Pages with solo play | ✅ |
| Accounts | Your unique name + a secret code you choose; progress kept for good in a Postgres database (Neon) online | ✅ |
| Next | Sound | ⏳ |

## Run it

No build step and nothing to install on a laptop: only [Node.js](https://nodejs.org) 20 or newer. On Windows, install it once with
`winget install OpenJS.NodeJS.LTS`, then close and reopen cmd.

```bash
cd laws
node server.js
```

**The server is the Arbiter.** It judges every law the moment it's written, with the game's own rule engine
(`js/rules.js`), keeps every point, and lifts the laws of players who leave. The game is always open:
players can join, run and write laws with or without a big screen.

- **Big screen (optional):** open `http://localhost:8000` on the computer (projector, laptop, TV). It shows the
  course, the leaderboard, the QR code and the rulebook, and is the host's moderator panel: write laws for
  free, repeal any law at any time, clear the rulebook, start a new game. Its own runner is for practice.
- **Players:** scan the QR code (press **J** on the big screen for a big one) or open the link the server
  prints, enter a name, then **Enter the Culling** to run. The **Laws** button during a run opens the laws
  page over the paused game. Phones and laptops join the same way; laptops run with the keyboard.
- **Only the computer running the server is the big screen** (or, on a hosted server, whoever opens it with
  the host password). Any other phone or laptop that opens the main address gets the name board and can't
  use the moderator controls. Without `--online` or hosting, players must be on the **same Wi-Fi**.

If phones can't connect: set your Wi-Fi to **Private** in Windows, and allow port 8000 (in an administrator cmd):

```bat
netsh advfirewall firewall add rule name="Laws game" dir=in action=allow protocol=TCP localport=8000 profile=private
```

### Playing with people on other networks

Phones on mobile data, other Wi-Fi, or in other cities can join through a free
[Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
(no account needed). Install it once:

```bat
winget install --id Cloudflare.cloudflared
```

Then start the server with `--online`:

```bat
node server.js --online
```

It prints a link like `https://some-random-words.trycloudflare.com/join`, and the QR code on the big screen
uses it automatically. The link changes each time you start the server. Anyone who has it can join,
so share it only with your players. Each phone runs its own world, so only laws and scores travel over
the internet, and slow connections play fine.

Cloudflare's free links can't stream live updates (Server-Sent Events), so phones on the online link
automatically ask the server for updates once a second instead (`js/live.js`, `/api/poll`). On the same
Wi-Fi they stream as before. Both kinds of player play in the same game and see each other.

**How many players:** the server was load-tested with 200 simulated players updating every second with
no failures (median answer 2 ms). In practice the limits are elsewhere: a home Wi-Fi
router is comfortable with roughly 20–40 phones, and a free Cloudflare link allows 200 requests in flight at
once, which suits about 100 players. The leaderboard sent out shows the top 20; everyone also sees their own rank.

### Putting the server online (a fixed address, laptop off)

The game runs on [Render](https://render.com)'s free plan straight from this GitHub repo, at
**https://laws-x3nm.onrender.com**. `render.yaml` holds the settings. To set it up again (or on another account):

1. On render.com, sign in with GitHub, choose **New → Blueprint**, and pick this repository.
2. When it asks for **LAWS_HOST_KEY**, type a password only you know (e.g. `moon-river-42`).
3. Wait for the deploy to finish. Render shows the address.
4. **Keep progress for good (the database):** see below. Without it, everything resets whenever the server sleeps.
5. **Players:** https://laws-x3nm.onrender.com/join. That's all they need, at any hour: the server judges the laws.
6. **Big screen (optional, for a TV at a party or to moderate):** `https://laws-x3nm.onrender.com/?host=<your password>`.
   Without the password, the address opens the name board, like any player.

Not using the Blueprint? **New → Web Service**, pick the repo, Language **Node**, Build command
`npm ci`, Start command `node server.js`, Instance type **Free**, and add the environment
variables `LAWS_HOST_KEY` and `DATABASE_URL`.

#### The database (Neon, free, no card)

Render's free servers forget their files when they sleep or redeploy, so online the server keeps progress in a
Postgres database instead. [Neon](https://neon.com)'s free plan has no time limit and 1 GB of storage, far more
than Laws needs.

1. On neon.com, sign up with GitHub and create a project (name `laws`, the default Postgres version, region
   **AWS US West 2 (Oregon)**, next to Render's default region).
2. Click **Connect** and copy the connection string (`postgresql://…neon.tech/neondb?sslmode=require…`).
3. On Render: the **laws** service → **Environment** → **Add environment variable**: key `DATABASE_URL`,
   value the connection string → **Save, rebuild and deploy**.
4. In the service's **Logs**, the server says `Progress : kept in the database (ep-…)`.

The server creates its two tables itself (`laws_players`, `laws_state`). It writes only the runners whose
numbers changed, every 3 seconds, and once more when Render stops it. If the database can't be reached at
start, the server stops instead of starting an empty game, and Render tries again. If it drops mid-game,
nothing is lost: the game carries on and saving resumes when it's back. `store.js` holds all of this.

Free-plan limits: the server sleeps after 15 minutes with nobody connected and takes up to a minute to wake
(the first player to open the link waits; everyone after that is instant). With the database, progress
survives that; without it, names and points reset when it sleeps or redeploys. Every push to
GitHub redeploys it.

Without any server (e.g. `npx serve`, or the website's **Play solo now**), the big screen runs solo: you
write the laws yourself in its Arbiter panel.

Three.js, the QR code library and the fonts (Yuji Syuku and Shippori Mincho, SIL Open Font License) are bundled in `vendor/`, so it works offline.

## Controls

| Key | Action |
|---|---|
| W / S or ↑ / ↓ | Run forward / back |
| A / D or ← / → | Turn (the camera follows the way you face) |
| Space | Jump |
| Scroll, or + / − keys | Zoom |
| R | Restart the stage |
| Q | Change graphics quality (it also adjusts by itself) |
| P or Esc | Pause / resume (players) |
| L | Open the laws page over the paused run (players) |
| J | Show / hide the big join QR code (big screen) |
| F | Full screen on / off (big screen and the website's solo game) |
| Enter | Next stage after a clear (big screen's practice run) |

Players can pause at any time with **❚❚**, and tapping **Laws** opens the laws page in a drawer over the game.
Your own world stops while it's open, timers included, and **Back to the run** picks up exactly where you were.
Switching away from the browser pauses too.

**Zoom on phones:** pinch with two fingers, or tap the **+ / −** buttons on the right edge. The zoom is
remembered on each device. Phones work both ways round: sideways is best, and held upright the top bar
goes onto two lines and the view widens so the sides of the course stay in sight.

## Blessings: laws that help

Not every law has to be deadly. A **blessing** helps every runner, and is marked in gold in the rulebook.

| Blessing | What it does | Limits |
|---|---|---|
| **Ward** (`"ward": true`) | No law can kill you or send you home: lava holds you like stone, and spirits that touch you burn away. Falling and the course's own spikes still kill. | Needs no trigger: while the law stands, **every stage** gives each runner one ward, waking **2.5 seconds after the stage starts** ("✦ ward in 2" shows it coming) and lasting 1–8 seconds. Strictly once per stage: dying (even before it wakes) or restarting the stage doesn't bring it back. |
| **Banish** (`"banish": true`) | Every cursed spirit on the course vanishes at once. | Not always, not on every jump or landing; on a timer at most every 10 s. |
| **A color made solid** (`"becomes": {"red": "solid"}`) | Turns a cursed color back into plain ground. The newer law overrules the older one. | None |

When your ward saves another runner, you earn **+5** (once per runner every 10 seconds).
A blessing can't also curse: wards and banishings can't share a law with kill, sent home or summon.

## The rule grammar

```json
{
  "text": "Every jump costs you a part of yourself.",
  "when": "jump",
  "target": "runner",
  "do": { "size": 0.85 },
  "for": "permanent"
}
```

| Field | Values |
|---|---|
| `when` | `always`, `jump`, `land`, `standstill:<sec>`, `touch:<color>`, `every:<sec>` |
| `target` | `runner`, `tiles`, `world` |
| `do` | `spawn` (`wraith` \| `spitter` \| `sentinel`) · `gravity`, `speed`, `jump`, `size` (multipliers; negative gravity flips it) · `wind` (push along +x, negative = other way) · `reverse`, `dark`, `fog`, `invert` (camera upside down) · `kill`, `restart` (sent back to start, not a death) · `becomes: { <color>: solid \| lava \| bouncy \| ice \| ghost \| drift }` |
| `for` | `"permanent"` (the effect lasts as long as the law stands) or seconds (0.5–30) |

Triggered permanent rules **stack**: "every jump makes you smaller" shrinks you a little more each jump,
until you die and the stack resets. A law stays in force until it's **repealed**, **overruled** by a newer
law about the same color, **lifted** because its author left, or the host clears the rulebook or starts a
new game.

Colors: `gray`, `red`, `blue`, `green`.

**Cursed spirits** (`spawn`): laws can summon enemies. With `always` the spirit haunts every life; with a
trigger, each firing summons one more (at most 8 at once), and a number in `for` is how many seconds it lasts.

Spirits are ranked by grade — Grade 1 is the most dangerous.

| Spirit (`spawn` value) | What it does | How to survive |
|---|---|---|
| **Grade 1 Wraith** (`wraith`) | floats through the air and slowly hunts the runner | keep moving — it can't be stomped |
| **Grade 2 Spitter** (`spitter`) | a floating eye over an island that spits cursed orbs | dodge the orbs, or stomp it |
| **Grade 3 Sentinel** (`sentinel`) | a stone guardian patrolling the next island ahead | jump on its head to banish it |

If a spirit kills another player's runner, the author of the law that summoned it earns **+10**. Spirits standing on an
island vanish if a law turns that island to lava or ghost.

**Repealing a law:** anyone can repeal any law — for a price — once it has stood for **90 seconds**
(the ✕ shows a countdown, then the price). Points are only taken if the repeal goes through.

| Repealing | Cost |
|---|---|
| Your own law | **10** |
| Someone else's law | **30** |
| From the big screen | free (the host is the moderator) |

A repealed law can't be written again for **2 minutes**. Spirits it summoned vanish with it.

**Laws may be deadly, but never unplayable.** The Arbiter keeps every stage winnable:
- **Seal stones.** Every island carries golden seal stones (one in the middle; several along a walkway,
  never under its spikes). No law can touch them. When a law curses a color — lava, ghost, or "touching it
  kills" — its islands turn deadly or vanish, but their seals stay: you cross by jumping seal to seal.
  An autopilot finishes all of stages 1–40 with *every* color lava, *every* color a ghost, and with touching
  any color deadly, using only the seals.
- The **start and exit islands are sanctuaries** (outlined in gold): no law can change them, and touching
  them doesn't count as touching a color — otherwise "gray is lava" would kill everyone at spawn forever.
- Laws that **kill or send the runner home** can't fire on something unavoidable: `always`, `every:N`,
  `land` or `jump` are rejected. `touch:<color>` and `standstill:N` are allowed — you can dodge those.
- However laws stack, jumps stay **at least 1.75 high** and long enough to clear the widest gap — and
  wind is capped so you can always still jump *into* it.
- Gravity can't be flipped **forever** (every island would be out of reach above you); flips need a time
  limit or a trigger.
- At most 3 spitters at once, and spirits never stand on a sanctuary.
- Jumps forgive a fraction of a second: you can still jump just after stepping off an edge.
- `reverse` swaps **left and right** when turning.

**Contradictions:** when two permanent rules give the same color different behaviours, the newer law
overrules the older one. The rulebook crosses the old law out and says which rule replaced it, and the
announcement reads *"RULE 4 OVERRULES RULE 1"*.

**Rejected outright:** any `always` rule that kills or sends the runner home — it would end the game.

When gravity flips, the runner falls up onto the underside of the sky and the camera rolls with it.

Every law passes `validateRule()` in `js/rules.js`, on the phone first and then on the server. Laws are
data, never code: nothing a player writes is ever run as a program.

## The look

A cursed domain, all generated in code (no image files):

- a crimson void with drifting mist, ash and embers, over a churning abyss
- **the Arbiter's eye** on the horizon — it follows the runner, blinks, and flares whenever a law is written or enforced
- floating shrine ruins: carved, cracked stone with jagged rock hanging beneath, purple cursed flames on the edges,
  and a glowing outline in the colony's color
- a hooded runner with glowing eyes and a talisman — it leans into runs, stretches on jumps, squashes on landing
- a stone gate with a swirling portal as the exit, and bloom over everything

## The race

Every phone runs its own copy of the course, under the same shared laws.

- **Stages never end.** Stages 1–2 are hand-made; from stage 3 on they're generated (always the same course
  for the same number) and get harder: smaller islands, wider gaps, steeper climbs, spiked walkways.
  Every generated stage from 3 to 40 is checked by an autopilot that has to finish it.
- **Reach the gate** and you go straight on to the next stage. **Die** and you restart the same stage.
- **The leaderboard** (big screen and phones) ranks everyone by the **points they have** — so spending
  points on a law costs you places. It also shows each player's deepest stage, which breaks ties.
- **Laws hit everyone.** When the Arbiter accepts a law, every runner's world changes at once.

| Racing | Points |
|---|---|
| Clear a stage (reach the next one for the first time) | **10 + the new stage number**, up to 50: Stage 2 pays 12, Stage 10 pays 20 |
| Another runner dies on your colony's island | **+2** for every member |
| Your law kills another player's runner | **+10** for you |
| Your ward saves another player's runner | **+5** for you |

On a phone: drag on the left half of the screen for the thumbstick (up = forward, sideways = turn), tap
**JUMP** on the right. On a computer, play.html uses the keyboard.

## The crowd

Everyone who joins is placed in one of three **colonies** — **Amber**, **Violet**, **Teal** — and every
island on the course belongs to one of them (its outline glows in that colony's color).

| | Points |
|---|---|
| Joining | start with **20** |
| Writing a law | costs **20** (only charged if the server accepts it) |


Phones can write a law **in their own words**, pick a quick pick, or build one step by step
(*when* → *then* → *for how long*). Laws are checked on the phone first, then judged by the server with the
same rule engine, so the two never disagree.

**In your own words** (`js/words.js`): type the law however you like, e.g. *"Every 10 seconds, red turns to
lava for 5 seconds"*, *"Touching blue sends you home"*, *"Gravity doubles"*, *"A wraith hunts the runners"*.
Under the box the phone shows how the game read it (*every 10 seconds → red becomes lava → for 5 seconds*)
before you submit, or what words it understands if it couldn't read it. Unplayable laws are still rejected.

**When a player leaves** (no page of theirs open for 20 seconds), the laws they wrote are lifted, so new
players don't start under laws nobody is around to answer for. The feed says so. The rulebook is
saved with everyone's progress (in the database online, `saves/players.json` on a laptop), so it survives a
server restart, locks and all. After a restart, each law's author has the same 20 seconds to come back.
Closing the tab, or leaving the browser for another app, counts as leaving once those 20 seconds pass.
**New game** on the big screen puts everyone back to 20 points and stage 1, and forgets every law.

## Entering and saving progress

Phones open on **the gate**: *Enter the World of Laws*. Your **name is your account**: names are unique (in any
mix of capitals, full-width letters or hidden characters), and your progress is kept under it. A new runner also
**chooses a secret code** (at least 4 letters or numbers; capitals don't matter). Nothing is emailed or sent: you
pick it, so you know it.

- **Same phone:** you stay signed in. A *Welcome back* card shows your points and stage, then *Continue*.
- **Another phone or laptop:** your name + your secret code, and you carry on where you left off.
- **Someone else types your name:** the game says the name is taken and asks for its code. After 5 wrong codes
  the name is locked for 5 minutes, so codes can't be guessed.
- **Starting completely fresh:** stop the server and delete the `saves` folder (on a laptop).

The server never stores the code itself, only a salted scrypt hash of it. A forgotten code can't be recovered:
the runner picks a new name. Progress (points, deepest stage, colony) is saved every few seconds and when the
server stops: in the database online, in `saves/players.json` on a laptop.

**When something can't go through, the screen says why.** Too few points for a law, a law that's still locked
(90 seconds), too few points to repeal one, or a law the Arbiter refuses: the message is pinned to the bottom of
the screen, and for a repeal it also appears under that law. Buttons never just grey out silently.

## The website

`site/` is the public front page, published with GitHub Pages at
**https://romaisamustabshirah.github.io/laws-3d/** by `.github/workflows/pages.yml` on every push to `main`.
The workflow also copies the game to `/play/`, where it runs solo with no server: a short entry asks for
your name (kept on that device, with your deepest stage, so you can continue later), then you write the
laws yourself in the Arbiter, in plain words. On a phone, Start goes full screen with the thumbstick and
JUMP, and the **Laws** button opens the Arbiter over the paused game. On a computer, **⤢ Full screen**
(or **F**) fills the screen; **Esc** leaves.

- **Turn it on once:** on GitHub, the repository's **Settings → Pages → Build and deployment → Source:
  GitHub Actions**. The repository has to be public on a free account.
- **Play with friends button:** links to the game server set in `FRIENDS_SERVER` near the bottom of
  `site/index.html` (now `https://laws-x3nm.onrender.com`). Set it to `''` to show the "host a game night" text instead.
- **Google:** add the site in [Google Search Console](https://search.google.com/search-console)
  (URL prefix: the address above), paste its verification tag where `site/index.html` marks the spot,
  push, verify, then submit `sitemap.xml`.

## Structure

```
laws/
├── server.js        game server and Arbiter: players, points, the rulebook
├── store.js         where progress is kept: saves/players.json, or the Postgres database (DATABASE_URL)
├── package.json     `npm start` runs the server; `pg` is only needed for the database
├── package-lock.json  the exact `pg` version Render installs
├── render.yaml      settings for hosting on Render
├── index.html       big screen: the course, leaderboard, rulebook, moderator panel
├── join.html        the gate and the laws page: enter, write and repeal laws, standings
├── play.html        your own run (phones and laptops)
├── style.css        big screen
├── phone.css        gate and laws page
├── play.css         the run
├── saves/           progress and the rulebook on a laptop (created by the server; not in git)
├── site/            the public website (GitHub Pages)
├── .github/         the workflow that publishes the website
├── vendor/          Three.js + its bloom effect files, qrcode-generator (MIT), fonts (SIL OFL)
└── js/
    ├── main.js      game loop, input, third-person camera, rounds, HUD
    ├── world.js     Three.js scene, lights, blocks, how each rule looks
    ├── fx.js        sky, abyss, the Arbiter's eye, flames, ash, stone texture
    ├── hero.js      the hooded runner and its animation
    ├── enemies.js   cursed spirits: wraith, spitter, sentinel (+ orbs, stomping)
    ├── level.js     hand-made and generated stages, block behaviour
    ├── runner.js    movement, gravity, box collisions
    ├── rules.js     rule grammar, validation, engine
    ├── presets.js   ready-made laws (quick picks)
    ├── ui.js        big screen: rulebook panel and the Arbiter box
    ├── crowd.js        big screen ↔ server: QR, leaderboard, rulebook, host actions
    ├── player-link.js  phone runner ↔ server: shared laws, progress, deaths
    ├── touch.js        thumbstick and jump button
    ├── live.js         live updates from the server, through any link (streams, or asks every second)
    ├── words.js        reads a law written in plain words
    └── phone.js        the join / laws page
```

## Inspiration

Laws is inspired by the **Culling Game** arc of *Jujutsu Kaisen* by Gege Akutami, in which players earn
points and spend them to add rules to the game they are trapped in, rules that others then exploit. Laws
turns that idea into a live crowd game: everyone runs, everyone writes, and the rulebook is shared.

What carries over: earning points and spending them to add rules, a game master that refuses a rule that
would end the game, and colonies. Laws adds its own answers: laws can be repealed for a price, overruled,
or lifted when their author leaves, and blessings can help instead of harm. Everything else (the world,
the Arbiter, the spirits, the runner, the art) is original.

Laws is a fan-inspired student project and is not affiliated with or endorsed by the creator or publishers
of *Jujutsu Kaisen*.
