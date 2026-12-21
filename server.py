"""
server.py — the Laws crowd server.

Run it from this folder:
    python server.py

It serves the game (http://localhost:8000) and the phone page (http://<your-LAN-IP>:8000/join).
Phones on the same Wi-Fi join (or anywhere, with  python server.py --online), get placed in a colony, earn points, and spend them to propose laws.

The game page in the browser is the authority: it judges every proposed law with its rule engine
and tells this server the verdict. This server only keeps players and points and passes messages.
Only Python's standard library is used — nothing to install.
"""

import json
import os
import queue
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("PORT") or os.environ.get("LAWS_PORT") or "8000")   # hosts like Render set PORT
HOST_KEY = os.environ.get("LAWS_HOST_KEY", "")   # on a hosted server: the big screen's password (?host=…)
ROOT = os.path.dirname(os.path.abspath(__file__))
SAVE_FILE = os.path.join(ROOT, "saves", "players.json")   # progress survives a restart
CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"         # no 0/O or 1/I/L to mix up
SAVED_FIELDS = ("pid", "code", "name", "colony", "points", "earned", "stage", "best", "best_at", "deaths")

PROPOSE_COST = 20       # points a law costs
START_POINTS = 20       # everyone can afford one law straight away
RACE_STAGE_BASE = 10    # clearing a stage (reaching the next one for the first time) earns this + the stage number,
RACE_STAGE_MAX = 50
RACE_LAW_SAVE = 5       # your blessing (a ward) saves another runner from death
SAVE_COOLDOWN = 10      # seconds before the same ward can pay for the same runner again
RACE_ZONE_DEATH = 2     # a runner dies on your colony's island: every member earns this
RACE_LAW_KILL = 10      # your law kills another player's runner: you earn this
REPEAL_OWN = 10         # repealing your own law
REPEAL_OTHER = 30       # repealing someone else's — destroying costs more than creating
LEAVE_GRACE = float(os.environ.get("LAWS_LEAVE_GRACE", 60))   # a player with no page open this long has left:
                                                              # their laws are lifted
COLONIES = [
    {"id": 0, "name": "Amber", "color": "#ffb020"},
    {"id": 1, "name": "Violet", "color": "#a970ff"},
    {"id": 2, "name": "Teal", "color": "#20d0c0"},
]

lock = threading.Lock()
players = {}            # pid -> player dict
proposals = {}          # proposal id -> {pid, rule, at}
rulebook = []           # latest rulebook sent by the game (full rules, authors' pids included — never broadcast)
rulebook_at = time.time()   # when the rulebook last arrived (to count down repeal locks)
rule_kills = {}             # rule id → how many runners it has killed (raises its repeal price)
rule_saves = {}             # rule id → how many times a blessing has saved a runner
game_start = time.time()
race_dirty = False      # the race board changed and should be re-sent
feed = []               # recent happenings, newest last
round_no = 0
clients = []            # list of {"q": Queue, "role": "host"|"phone", "pid": str|None}
# the address phones should use: set by --online, by hand, or by the host (Render tells us its own address)
public_url = (os.environ.get("LAWS_PUBLIC_URL") or os.environ.get("RENDER_EXTERNAL_URL") or "").rstrip("/")


# ----------------------------------------------------------------- saving progress
def new_code():
    """A short return code: with your name it brings your runner back on any phone or link."""
    taken = {p.get("code") for p in players.values()}
    while True:
        code = "".join(secrets.choice(CODE_LETTERS) for _ in range(4))
        if code not in taken:
            return code


def name_key(name):
    return name.casefold()


def find_by_name(name):
    key = name_key(name)
    return next((p for p in players.values() if name_key(p["name"]) == key), None)


def save_snapshot():
    """The part of every player worth keeping. Caller holds the lock."""
    return [{k: p[k] for k in SAVED_FIELDS} for p in players.values()]


def write_save(snapshot):
    os.makedirs(os.path.dirname(SAVE_FILE), exist_ok=True)
    tmp = SAVE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "players": snapshot}, f, ensure_ascii=False, indent=1)
    os.replace(tmp, SAVE_FILE)      # never leaves a half-written file behind


def load_save():
    if not os.path.exists(SAVE_FILE):
        return 0
    try:
        with open(SAVE_FILE, encoding="utf-8") as f:
            saved = json.load(f).get("players", [])
    except (OSError, ValueError) as e:
        print(f"  couldn't read {SAVE_FILE} ({e}); starting fresh")
        return 0
    for d in saved:
        if not isinstance(d, dict) or not d.get("pid") or not d.get("name"):
            continue
        p = {"pid": str(d["pid"]), "name": str(d["name"])[:16], "colony": int(d.get("colony", 0)) % len(COLONIES),
             "points": int(d.get("points", START_POINTS)), "earned": int(d.get("earned", 0)),
             "stage": int(d.get("stage", 0)), "best": int(d.get("best", 0)),
             "best_at": float(d.get("best_at", 0.0)), "deaths": int(d.get("deaths", 0)),
             "frozen": False, "pending": False, "last_change": 0, "last_seen": 0.0}
        if find_by_name(p["name"]):
            continue
        p["code"] = str(d.get("code") or "") or new_code()
        players[p["pid"]] = p
    return len(players)


def save_loop():
    """Write progress to disk every few seconds, but only when something changed."""
    last = None
    while True:
        time.sleep(3)
        with lock:
            snapshot = save_snapshot()
        text = json.dumps(snapshot)
        if text != last:
            try:
                write_save(snapshot)
                last = text
            except OSError as e:
                print(f"  couldn't save progress: {e}")


# ----------------------------------------------------------------- helpers
def stage_reward(stage):
    """Points for reaching `stage` for the first time (i.e. clearing the one before it)."""
    return min(RACE_STAGE_BASE + stage, RACE_STAGE_MAX)


def join_base():
    """Where phones should go: the public tunnel link when online, otherwise this PC on the Wi-Fi."""
    return public_url or f"http://{lan_ip()}:{PORT}"


def start_tunnel():
    """--online: open a free Cloudflare quick tunnel so phones on any network can join."""
    global public_url
    exe = shutil.which("cloudflared")
    if not exe:
        print("  --online needs cloudflared. Install it once with:")
        print("      winget install --id Cloudflare.cloudflared")
        print("  then close and reopen cmd. Carrying on Wi-Fi only.")
        return None
    # --protocol http2: connect to Cloudflare over ordinary HTTPS (TCP 443). The default, QUIC over UDP,
    # is blocked on many networks, and then the link is handed out but never reaches this computer.
    proc = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--protocol", "http2",
                             "--url", f"http://localhost:{PORT}"],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            encoding="utf-8", errors="replace")
    found = threading.Event()
    connected = threading.Event()
    recent = []          # cloudflared's last lines, to explain a failure

    def read():
        global public_url
        for line in proc.stdout:
            recent.append(line.rstrip())
            del recent[:-6]
            # the tunnel's own address, e.g. https://happy-blue-tiger.trycloudflare.com — not
            # https://api.trycloudflare.com, the Cloudflare service cloudflared asks for a tunnel
            for url in re.findall(r"https://([a-z0-9-]+)\.trycloudflare\.com", line):
                if url != "api" and not public_url:
                    public_url = f"https://{url}.trycloudflare.com"
                    found.set()
            if "Registered tunnel connection" in line and not connected.is_set():
                connected.set()
                print("  online link is connected: phones can open it now")
    threading.Thread(target=read, daemon=True).start()
    print("  opening the online link (up to 30 s)...")
    if not found.wait(30):
        print("  Cloudflare didn't give a link. Carrying on Wi-Fi only. Its last words:")
        for line in recent:
            print("    " + line)
    return proc


def lan_ip():
    """The address phones on the same Wi-Fi can reach. No traffic is actually sent."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def own(p):
    """What a player may see about themselves (includes their secret pid)."""
    return {
        "pid": p["pid"],
        "code": p["code"],
        "name": p["name"],
        "colony": p["colony"],
        "points": p["points"],
        "earned": p["earned"],
        "frozen": p["frozen"],
        "pending": p["pending"],
        "repealing": p.get("repealing"),
        "stage": p["stage"],
        "best": p["best"],
        "rank": rank_of(p),
    }


def rank_of(p):
    """This player's place on the leaderboard (1 = most points)."""
    order = leaderboard_order()
    return order.index(p) + 1 if p in order else None


def public(p):
    """What everyone may see about a player — never the pid, or anyone could act as them."""
    return {
        "name": p["name"],
        "colony": p["colony"],
        "earned": p["earned"],
        "frozen": p["frozen"],
    }


def repeal_price(rule, pid):
    """What it costs this player to repeal this law: their own is cheap, anyone else's costs more."""
    author = rule.get("author") or {}
    if author.get("pid") == pid:
        return REPEAL_OWN
    return REPEAL_OTHER


def public_rulebook(for_pid=None):
    """The rulebook as a phone sees it: full rules, authors without their pids,
    "mine" on that phone's own laws, what repealing each would cost them, and how long until it can be."""
    out = []
    waited = time.time() - rulebook_at
    for r in rulebook:
        r = dict(r)
        author = r.get("author") if isinstance(r.get("author"), dict) else None
        r["mine"] = bool(author and for_pid and author.get("pid") == for_pid)
        if author:
            r["author"] = {"name": author.get("name"), "colony": author.get("colony")}
        r["lockLeft"] = max(0, int((r.get("lockLeft") or 0) - waited))
        r["kills"] = rule_kills.get(r.get("id"), 0)
        r["saves"] = rule_saves.get(r.get("id"), 0)
        r["repealCost"] = repeal_price(dict(r, author=author or {}), for_pid)
        out.append(r)
    return out


def send_rulebook():
    """Each phone gets its own copy (so it knows which laws are its own)."""
    for c in clients:
        if c["role"] == "phone":
            c["q"].put(json.dumps({"type": "rulebook", "rules": public_rulebook(c["pid"])}))


def leaderboard_order():
    """Most points first; then the deepest stage; then whoever got there sooner."""
    return sorted(players.values(), key=lambda p: (-p["points"], -p["best"], p["best_at"] or 1e12))


RACE_BOARD_SIZE = 20   # the leaderboard sent out shows the top 20; everyone also gets their own rank


def race_board():
    """The leaderboard everyone sees: ranked by points, with each player's deepest stage. Top 20 only,
    so a big crowd doesn't send every phone every player twice a second."""
    now = time.time()
    return [{
        "name": p["name"],
        "colony": p["colony"],
        "points": p["points"],
        "stage": p["stage"],
        "best": p["best"],
        "time": round(p["best_at"], 1),
        "deaths": p["deaths"],
        "running": now - p["last_seen"] < 8,
    } for p in leaderboard_order()[:RACE_BOARD_SIZE]]


def colony_scores():
    out = []
    for c in COLONIES:
        members = [p for p in players.values() if p["colony"] == c["id"]]
        out.append({**c, "members": len(members), "earned": sum(p["earned"] for p in members)})
    return out


def send(msg, role=None, pid=None):
    """Queue a message for matching clients. Caller holds the lock."""
    data = json.dumps(msg)
    for c in clients:
        if role and c["role"] != role:
            continue
        if pid and c["pid"] != pid:
            continue
        c["q"].put(data)


def host_connected():
    return any(c["role"] == "host" for c in clients)


def add_feed(text, colony=None):
    item = {"text": text, "colony": colony, "at": time.time()}
    feed.append(item)
    del feed[:-30]
    send({"type": "feed", "item": item})


def touch_player(p):
    """Score changed: the player is active this round."""
    p["last_change"] = round_no
    p["frozen"] = False


def push_player(p):
    send({"type": "you", "player": own(p)}, pid=p["pid"])


def greet(client):
    """The first messages a page gets when it starts listening. Caller holds the lock."""
    q, role, pid = client["q"], client["role"], client["pid"]
    if role == "host":
        # the rulebook comes back too, so refreshing the big screen doesn't wipe every law
        waited = time.time() - rulebook_at
        book = [dict(r, lockLeft=max(0, int(r.get("lockLeft", 0) - waited))) for r in rulebook]
        q.put(json.dumps({"type": "hello", "players": [public(p) for p in players.values()],
                          "colonies": colony_scores(), "feed": feed[-10:], "race": race_board(),
                          "rulebook": book}))
        print("  game screen connected")
    else:
        q.put(json.dumps({"type": "scores", "colonies": colony_scores(),
                          "players": [public(p) for p in players.values()]}))
        q.put(json.dumps({"type": "rulebook", "rules": public_rulebook(pid)}))
        q.put(json.dumps({"type": "race", "board": race_board()}))
        if pid in players:
            q.put(json.dumps({"type": "you", "player": own(players[pid])}))


POLL_TIMEOUT = 20   # a page that stops asking for updates this long is forgotten


def check_leavers():
    """A player with no page open (no live connection) for LEAVE_GRACE seconds has left the game:
    the big screen lifts their laws, so new players don't inherit them. Caller holds the lock."""
    if not host_connected():
        return                          # the big screen decides; it isn't listening right now
    now = time.time()
    here = {c["pid"] for c in clients if c.get("pid")}
    for p in players.values():
        if p["pid"] in here:
            p["away_since"] = None
            p["laws_lifted"] = False
            continue
        if p.get("away_since") is None:
            p["away_since"] = now
            continue
        if p.get("laws_lifted") or now - p["away_since"] < LEAVE_GRACE:
            continue
        theirs = [r for r in rulebook if (r.get("author") or {}).get("pid") == p["pid"]]
        p["laws_lifted"] = True
        if theirs:
            send({"type": "lift", "pid": p["pid"], "name": p["name"]}, role="host")
            ids = ", ".join(str(r.get("id")) for r in theirs)
            add_feed(f"{p['name']} left the Culling: their law{'s' if len(theirs) > 1 else ''} ({ids}) "
                     f"{'are' if len(theirs) > 1 else 'is'} lifted", p["colony"])


def race_loop():
    """Send the leaderboard at most twice a second, and only when it changed —
    so many runners and points changing don't flood every phone."""
    global race_dirty
    last = None
    while True:
        time.sleep(0.5)
        with lock:
            now = time.time()
            clients[:] = [c for c in clients if not c.get("cid") or now - c.get("seen", now) < POLL_TIMEOUT]
            check_leavers()
            board = race_board()
            snapshot = json.dumps([(r["name"], r["points"], r["best"], r["running"]) for r in board])
            if snapshot != last or race_dirty:
                last = snapshot
                race_dirty = False
                send({"type": "race", "board": board})
                for p in players.values():
                    push_player(p)          # ranks may have changed


def push_scores():
    colonies = colony_scores()
    send({"type": "scores", "colonies": colonies, "players": [public(p) for p in players.values()]}, role="host")
    send({"type": "scores", "colonies": colonies}, role="phone")    # phones only show the colonies


# ----------------------------------------------------------------- request handling
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, fmt, *args):
        pass  # keep the console quiet; important things are printed below

    def end_headers(self):
        # never let the browser keep old copies of the game files
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    # ---------- small response helpers
    def json_out(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass             # the page went away mid-answer (closed, or a phone lost signal)

    def json_in(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20000:
            return None
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return None

    # ---------- GET
    def is_local(self):
        """True only for the computer running the server, opened directly (not through the tunnel).
        That computer is the big screen; everyone else is a player."""
        ip = self.client_address[0]
        loopback = ip in ("127.0.0.1", "::1", "::ffff:127.0.0.1")
        proxied = any(self.headers.get(h) for h in ("CF-Connecting-IP", "X-Forwarded-For", "Cf-Ray"))
        return loopback and not proxied

    def is_host(self, qs=None):
        """The big screen: the computer running the server, or, on a hosted server, whoever opened it
        with the host key (https://…/?host=KEY)."""
        if self.is_local():
            return True
        if not HOST_KEY:
            return False
        key = self.headers.get("X-Laws-Host") or ((qs or {}).get("host") or [""])[0]
        return bool(key) and secrets.compare_digest(key, HOST_KEY)

    def redirect(self, where):
        self.send_response(302)
        self.send_header("Location", where)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        url = urlparse(self.path)
        if url.path in ("/", "/index.html") and not self.is_host(parse_qs(url.query)):
            return self.redirect("/join")        # other phones and laptops get the name board, not the big screen
        if url.path in ("/join", "/join/"):
            self.path = "/join.html"
            return super().do_GET()
        if url.path in ("/play", "/play/"):
            self.path = "/play.html"
            return super().do_GET()
        if url.path == "/api/info":
            return self.json_out({
                "joinUrl": f"{join_base()}/join",
                "online": bool(public_url),
                "cost": PROPOSE_COST,
                "start": START_POINTS,
                "colonies": COLONIES,
            })
        if url.path == "/api/me":
            pid = parse_qs(url.query).get("pid", [""])[0]
            with lock:
                p = players.get(pid)
                if not p:
                    return self.json_out({"error": "unknown player"}, 404)
                return self.json_out({"player": own(p), "rulebook": public_rulebook(pid), "colonies": colony_scores(),
                                      "race": race_board()})
        if url.path == "/api/poll":
            return self.poll(parse_qs(url.query))
        if url.path == "/api/events":
            return self.events(parse_qs(url.query))
        if url.path.startswith("/api/"):
            return self.json_out({"error": "not found"}, 404)
        return super().do_GET()

    def poll(self, qs):
        """The same live updates as /api/events, collected by asking every second.
        Used where a link can't stream events (Cloudflare's free quick tunnels buffer them)."""
        cid = qs.get("cid", [""])[0]
        with lock:
            client = next((c for c in clients if c.get("cid") and c["cid"] == cid), None) if cid else None
            if client is None:
                role = "host" if qs.get("role", [""])[0] == "host" and self.is_host(qs) else "phone"
                client = {"q": queue.Queue(), "role": role, "pid": qs.get("pid", [None])[0],
                          "cid": secrets.token_urlsafe(9)}
                clients.append(client)
                greet(client)
            client["seen"] = time.time()
            out = []
            while True:
                try:
                    out.append(json.loads(client["q"].get_nowait()))
                except queue.Empty:
                    break
            # only the newest leaderboard, scores, rulebook and "you" matter: drop older copies
            latest = {}
            for i, m in enumerate(out):
                if m.get("type") in ("race", "you", "scores", "rulebook"):
                    latest[m["type"]] = i
            out = [m for i, m in enumerate(out) if m.get("type") not in latest or latest[m["type"]] == i]
        return self.json_out({"cid": client["cid"], "messages": out})

    def events(self, qs):
        """Server-sent events: one long-lived response per page."""
        role = "host" if qs.get("role", [""])[0] == "host" and self.is_host(qs) else "phone"
        pid = qs.get("pid", [None])[0]
        q = queue.Queue()
        client = {"q": q, "role": role, "pid": pid}

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")   # let tunnels pass each event straight through
        self.end_headers()

        with lock:
            clients.append(client)
            greet(client)
        try:
            while True:
                try:
                    data = q.get(timeout=5)     # a ping every 5 s also notices closed pages quickly
                    self.wfile.write(f"data: {data}\n\n".encode())
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            with lock:
                if client in clients:
                    clients.remove(client)
                if role == "host":
                    print("  game screen disconnected")

    # ---------- POST
    def do_HEAD(self):
        if urlparse(self.path).path in ("/join", "/join/"):
            self.path = "/join.html"
        if urlparse(self.path).path in ("/play", "/play/"):
            self.path = "/play.html"
        return super().do_HEAD()

    def do_POST(self):
        path = urlparse(self.path).path
        if path.startswith("/api/host/") and not self.is_host():
            return self.json_out({"error": "Only the big screen can do that."}, 403)
        body = self.json_in()
        if body is None:
            return self.json_out({"error": "bad request"}, 400)
        routes = {
            "/api/join": self.join,
            "/api/propose": self.propose,
            "/api/resume": self.resume,
            "/api/host/verdict": self.verdict,
            "/api/host/award": self.award,
            "/api/host/rulebook": self.set_rulebook,
            "/api/host/round": self.next_round,
            "/api/host/reset": self.reset,
            "/api/run/progress": self.run_progress,
            "/api/repeal": self.repeal,
            "/api/host/repeal_result": self.repeal_result,
            "/api/run/death": self.run_death,
            "/api/run/saved": self.run_saved,
        }
        fn = routes.get(path)
        if not fn:
            return self.json_out({"error": "not found"}, 404)
        return fn(body)

    def join(self, body):
        name = " ".join(str(body.get("name", "")).split())[:16]
        if not name:
            return self.json_out({"error": "Type a name first."}, 400)
        with lock:
            if find_by_name(name):
                return self.json_out({"error": f"{name} is already in the Culling. If that's you, choose "
                                               "\"I've been here before\" and use your return code."}, 409)
            # put the newcomer in the smallest colony
            sizes = [sum(1 for p in players.values() if p["colony"] == c["id"]) for c in COLONIES]
            colony = sizes.index(min(sizes))
            pid = secrets.token_urlsafe(9)
            p = {"pid": pid, "code": new_code(), "name": name, "colony": colony, "points": START_POINTS, "earned": 0,
                 "frozen": False, "pending": False, "last_change": round_no,
                 "stage": 0, "best": 0, "best_at": 0.0, "deaths": 0, "last_seen": 0.0}
            players[pid] = p
            send({"type": "join", "player": public(p)}, role="host")
            add_feed(f"{name} joined the {COLONIES[colony]['name']} colony", colony)
            push_scores()
            print(f"  + {name} joined {COLONIES[colony]['name']}")
            return self.json_out({"player": own(p), "rulebook": public_rulebook(pid), "colonies": colony_scores(),
                                  "race": race_board()})

    def resume(self, body):
        """A returning runner: name + return code bring back their points and stage, on any phone or link."""
        name = " ".join(str(body.get("name", "")).split())[:16]
        code = "".join(str(body.get("code", "")).split()).upper()[:8]
        with lock:
            p = find_by_name(name) if name else None
            if not p or not code or not secrets.compare_digest(p["code"], code):
                return self.json_out({"error": "No runner with that name and code."}, 404)
            print(f"  ↺ {p['name']} returned")
            return self.json_out({"player": own(p), "rulebook": public_rulebook(p["pid"]),
                                  "colonies": colony_scores(), "race": race_board()})

    def propose(self, body):
        pid = body.get("pid")
        rule = body.get("rule")
        with lock:
            p = players.get(pid)
            if not p:
                return self.json_out({"error": "Unknown player — join again."}, 404)
            if not isinstance(rule, dict):
                return self.json_out({"error": "That isn't a rule."}, 400)
            if p["pending"]:
                return self.json_out({"error": "The Arbiter is still judging your last law."}, 409)
            if p["points"] < PROPOSE_COST:
                return self.json_out({"error": f"A law costs {PROPOSE_COST} points. You have {p['points']}."}, 402)
            if not host_connected():
                return self.json_out({"error": "The game screen isn't listening right now."}, 503)
            proposal_id = secrets.token_urlsafe(6)
            proposals[proposal_id] = {"pid": pid, "rule": rule, "at": time.time()}
            p["pending"] = True
            push_player(p)
            send({"type": "proposal", "id": proposal_id, "rule": rule,
                  "author": {"pid": pid, "name": p["name"], "colony": p["colony"]}}, role="host")
            return self.json_out({"ok": True, "proposalId": proposal_id})

    def verdict(self, body):
        with lock:
            prop = proposals.pop(body.get("proposalId"), None)
            if not prop:
                return self.json_out({"error": "unknown proposal"}, 404)
            p = players.get(prop["pid"])
            if not p:
                return self.json_out({"ok": True})
            p["pending"] = False
            ok = bool(body.get("ok"))
            if ok:
                p["points"] -= PROPOSE_COST
                touch_player(p)
                over = body.get("overrules") or []
                extra = f" — it overrules Rule {', '.join(map(str, over))}" if over else ""
                add_feed(f"{p['name']} wrote Rule {body.get('ruleId')}: “{body.get('text', '')}”{extra}", p["colony"])
            send({"type": "verdict", "ok": ok, "ruleId": body.get("ruleId"), "errors": body.get("errors") or [],
                  "overrules": body.get("overrules") or []}, pid=p["pid"])
            push_player(p)
            push_scores()
            return self.json_out({"ok": True})

    def award(self, body):
        """Give points to one player (pid) or every member of a colony.
        reason is shown to the players who get the points; public (optional) is shown to everyone."""
        amount = int(body.get("amount") or 0)
        reason = str(body.get("reason", ""))[:120]
        public_text = str(body.get("public") or reason)[:120]
        with lock:
            targets = []
            if body.get("pid") in players:
                targets = [players[body["pid"]]]
            elif body.get("colony") is not None:
                targets = [p for p in players.values() if p["colony"] == body.get("colony")]
            for p in targets:
                p["points"] += amount
                p["earned"] += amount
                touch_player(p)
                send({"type": "award", "amount": amount, "reason": reason}, pid=p["pid"])
                push_player(p)
            if targets and public_text:
                add_feed(public_text, body.get("colony") if body.get("colony") is not None else targets[0]["colony"])
            push_scores()
            return self.json_out({"ok": True, "awarded": len(targets)})

    def set_rulebook(self, body):
        global rulebook, rulebook_at
        rules = body.get("rules")
        if not isinstance(rules, list):
            return self.json_out({"error": "rules must be a list"}, 400)
        with lock:
            rulebook = rules[:100]
            rulebook_at = time.time()
            send_rulebook()
            return self.json_out({"ok": True})

    # ---------- repealing a law
    def repeal(self, body):
        """A player pays to repeal a law — anyone's. The game decides (it checks the 90-second lock);
        the points are only taken if the repeal goes through."""
        with lock:
            p = players.get(body.get("pid"))
            if not p:
                return self.json_out({"error": "Unknown player — join again."}, 404)
            rule = next((r for r in rulebook if r.get("id") == body.get("ruleId")), None)
            if not rule:
                return self.json_out({"error": "That law no longer exists."}, 404)
            if p.get("repealing"):
                return self.json_out({"error": "The Arbiter is still deciding your last repeal."}, 409)
            price = repeal_price(rule, p["pid"])
            if p["points"] < price:
                return self.json_out({"error": f"Repealing Rule {rule['id']} costs {price} points. You have {p['points']}."}, 402)
            if not host_connected():
                return self.json_out({"error": "The game screen isn't listening right now."}, 503)
            p["repealing"] = {"ruleId": rule["id"], "price": price}
            send({"type": "repeal", "ruleId": rule["id"], "by": {"pid": p["pid"], "name": p["name"]}}, role="host")
            return self.json_out({"ok": True, "price": price})

    def repeal_result(self, body):
        with lock:
            p = players.get(body.get("pid"))
            if p:
                pending = p.pop("repealing", None) or {}
                ok = bool(body.get("ok"))
                price = pending.get("price", 0)
                if ok:
                    p["points"] -= price
                    touch_player(p)
                    rule_kills.pop(body.get("ruleId"), None)
                    rule_saves.pop(body.get("ruleId"), None)
                    add_feed(f"{p['name']} paid {price} to repeal Rule {body.get('ruleId')}", p["colony"])
                send({"type": "repeal_result", "ruleId": body.get("ruleId"), "ok": ok, "price": price,
                      "error": str(body.get("error", ""))[:160]}, pid=p["pid"])
                push_player(p)
                push_scores()
            return self.json_out({"ok": True})

    def next_round(self, body):
        """A round ended (the big screen counts rounds)."""
        global round_no
        with lock:
            round_no += 1
            return self.json_out({"ok": True, "round": round_no})

    def reset(self, body):
        """New game: everyone back to the starting points (players stay joined)."""
        global round_no, game_start, race_dirty
        with lock:
            round_no = 0
            proposals.clear()
            game_start = time.time()
            rulebook.clear()
            rule_kills.clear()
            rule_saves.clear()
            for p in players.values():
                p.update(points=START_POINTS, earned=0, frozen=False, pending=False, last_change=0,
                         stage=0, best=0, best_at=0.0, deaths=0)
                push_player(p)
            add_feed("A new game begins. Every law is forgotten.")
            send({"type": "newgame"})
            race_dirty = True
            push_scores()
            return self.json_out({"ok": True})

    # ---------- racing: every phone runs the course itself
    def run_progress(self, body):
        """A phone reports where its runner is. Reaching a new stage earns points."""
        global race_dirty
        with lock:
            p = players.get(body.get("pid"))
            if not p:
                return self.json_out({"error": "unknown player"}, 404)
            try:
                stage = max(1, min(999, int(body.get("stage", 1))))
            except (TypeError, ValueError):
                return self.json_out({"error": "bad stage"}, 400)
            p["last_seen"] = time.time()
            if stage != p["stage"]:
                race_dirty = True
            p["stage"] = stage
            if stage > p["best"]:
                # only one stage at a time can be claimed: you can't skip ahead
                if stage > p["best"] + 1 and p["best"] > 0:
                    stage = p["best"] + 1
                    p["stage"] = stage
                first = p["best"] > 0
                p["best"] = stage
                p["best_at"] = time.time() - game_start
                race_dirty = True
                if first:
                    reward = stage_reward(stage)
                    p["points"] += reward
                    p["earned"] += reward
                    touch_player(p)
                    send({"type": "award", "amount": reward, "reason": f"You cleared Stage {stage - 1}"},
                         pid=p["pid"])
                    push_player(p)
                    push_scores()
                    if stage % 3 == 0:
                        add_feed(f"{p['name']} reached Stage {stage}", p["colony"])
            return self.json_out({"ok": True, "best": p["best"]})

    def run_death(self, body):
        """A phone's runner died. Its island's colony earns a little; a law that killed it pays its author."""
        global race_dirty
        with lock:
            p = players.get(body.get("pid"))
            if not p:
                return self.json_out({"error": "unknown player"}, 404)
            p["deaths"] += 1
            p["last_seen"] = time.time()
            race_dirty = True
            colony = body.get("colony")
            if colony in (0, 1, 2):
                for m in players.values():
                    if m["colony"] == colony and m is not p:
                        m["points"] += RACE_ZONE_DEATH
                        m["earned"] += RACE_ZONE_DEATH
                        touch_player(m)
                        push_player(m)
            rule_id = body.get("ruleId")
            if rule_id is not None:
                rule = next((r for r in rulebook if r.get("id") == rule_id), None)
                author_pid = (rule or {}).get("author", {}) or {}
                author_pid = author_pid.get("pid") if isinstance(author_pid, dict) else None
                if rule:
                    rule_kills[rule_id] = rule_kills.get(rule_id, 0) + 1
                    send_rulebook()                  # its repeal price just went up
                author = players.get(author_pid)
                if author and author is not p:
                    author["points"] += RACE_LAW_KILL
                    author["earned"] += RACE_LAW_KILL
                    touch_player(author)
                    send({"type": "award", "amount": RACE_LAW_KILL,
                          "reason": f"Your Rule {rule_id} struck down {p['name']}"}, pid=author["pid"])
                    push_player(author)
                    add_feed(f"{author['name']}'s Rule {rule_id} struck down {p['name']}", author["colony"])
            push_scores()
            return self.json_out({"ok": True})

    def run_saved(self, body):
        """A ward (a blessing) turned a death away from a phone's runner: its author earns a little."""
        with lock:
            p = players.get(body.get("pid"))
            if not p:
                return self.json_out({"error": "unknown player"}, 404)
            rule_id = body.get("ruleId")
            rule = next((r for r in rulebook if r.get("id") == rule_id), None)
            if not rule or not (rule.get("do") or {}).get("ward"):
                return self.json_out({"ok": False})
            now = time.time()
            seen = p.setdefault("saved_by", {})
            if now - seen.get(rule_id, 0) < SAVE_COOLDOWN:
                return self.json_out({"ok": False})
            seen[rule_id] = now
            rule_saves[rule_id] = rule_saves.get(rule_id, 0) + 1
            send_rulebook()
            author = rule.get("author") if isinstance(rule.get("author"), dict) else {}
            author = players.get(author.get("pid"))
            if author and author is not p:
                author["points"] += RACE_LAW_SAVE
                author["earned"] += RACE_LAW_SAVE
                touch_player(author)
                send({"type": "award", "amount": RACE_LAW_SAVE,
                      "reason": f"Your blessing, Rule {rule_id}, saved {p['name']}"}, pid=author["pid"])
                push_player(author)
                push_scores()
                add_feed(f"{author['name']}'s blessing saved {p['name']}", author["colony"])
            return self.json_out({"ok": True})


def main():
    ThreadingHTTPServer.request_queue_size = 256      # many phones connecting at once: queue them, don't refuse
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    with lock:
        n = load_save()
    threading.Thread(target=race_loop, daemon=True).start()
    threading.Thread(target=save_loop, daemon=True).start()
    print()
    print("  LAWS crowd server")
    if n:
        print(f"  Progress    : {n} runner{'s' if n != 1 else ''} loaded from saves/players.json")
    tunnel = start_tunnel() if "--online" in sys.argv else None
    if os.environ.get("RENDER") or (HOST_KEY and public_url and "trycloudflare" not in public_url):
        print(f"  Game screen : {public_url or 'https://<this address>'}/?host=<your LAWS_HOST_KEY>")
    else:
        print(f"  Game screen : http://localhost:{PORT}")
    if public_url:
        print(f"  Phones join : {public_url}/join   (any network, any country)")
    else:
        print(f"  Phones join : http://{lan_ip()}:{PORT}/join   (same Wi-Fi)")
    print("  Stop        : Ctrl + C")
    print()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  stopped")
        with lock:
            snapshot = save_snapshot()
        try:
            write_save(snapshot)
        except OSError:
            pass
        server.server_close()
        if tunnel:
            tunnel.terminate()
        sys.exit(0)


if __name__ == "__main__":
    main()
