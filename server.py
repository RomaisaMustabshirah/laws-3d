"""
server.py — the Laws crowd server.

Run it from this folder:
    python server.py

It serves the game (http://localhost:8000) and the phone page (http://<your-LAN-IP>:8000/join).
Phones on the same Wi-Fi join, get placed in a colony, earn points, and spend them to propose laws.

The game page in the browser is the authority: it judges every proposed law with its rule engine
and tells this server the verdict. This server only keeps players and points and passes messages.
Only Python's standard library is used — nothing to install.
"""

import json
import os
import queue
import secrets
import socket
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("LAWS_PORT", "8000"))
ROOT = os.path.dirname(os.path.abspath(__file__))

PROPOSE_COST = 20       # points a law costs
START_POINTS = 20       # everyone can afford one law straight away
STAGNANT_ROUNDS = 3     # rounds with no score change before your powers are sealed
COLONIES = [
    {"id": 0, "name": "Amber", "color": "#ffb020"},
    {"id": 1, "name": "Violet", "color": "#a970ff"},
    {"id": 2, "name": "Teal", "color": "#20d0c0"},
]

lock = threading.Lock()
players = {}            # pid -> player dict
proposals = {}          # proposal id -> {pid, rule, at}
rulebook = []           # latest rulebook sent by the game, shown on phones
feed = []               # recent happenings, newest last
round_no = 0
clients = []            # list of {"q": Queue, "role": "host"|"phone", "pid": str|None}


# ----------------------------------------------------------------- helpers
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


def public(p):
    """What a phone may see about a player."""
    return {
        "pid": p["pid"],
        "name": p["name"],
        "colony": p["colony"],
        "points": p["points"],
        "earned": p["earned"],
        "frozen": p["frozen"],
        "pending": p["pending"],
    }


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
    send({"type": "you", "player": public(p)}, pid=p["pid"])


def push_scores():
    send({"type": "scores", "colonies": colony_scores(), "players": [public(p) for p in players.values()]})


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
        self.wfile.write(body)

    def json_in(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20000:
            return None
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except json.JSONDecodeError:
            return None

    # ---------- GET
    def do_GET(self):
        url = urlparse(self.path)
        if url.path in ("/join", "/join/"):
            self.path = "/join.html"
            return super().do_GET()
        if url.path == "/api/info":
            return self.json_out({
                "joinUrl": f"http://{lan_ip()}:{PORT}/join",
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
                return self.json_out({"player": public(p), "rulebook": rulebook, "colonies": colony_scores()})
        if url.path == "/api/events":
            return self.events(parse_qs(url.query))
        if url.path.startswith("/api/"):
            return self.json_out({"error": "not found"}, 404)
        return super().do_GET()

    def events(self, qs):
        """Server-sent events: one long-lived response per page."""
        role = "host" if qs.get("role", [""])[0] == "host" else "phone"
        pid = qs.get("pid", [None])[0]
        q = queue.Queue()
        client = {"q": q, "role": role, "pid": pid}

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        with lock:
            clients.append(client)
            if role == "host":
                q.put(json.dumps({"type": "hello", "players": [public(p) for p in players.values()],
                                  "colonies": colony_scores(), "feed": feed[-10:]}))
                print("  game screen connected")
            else:
                q.put(json.dumps({"type": "scores", "colonies": colony_scores(),
                                  "players": [public(p) for p in players.values()]}))
                q.put(json.dumps({"type": "rulebook", "rules": rulebook}))
                if pid in players:
                    q.put(json.dumps({"type": "you", "player": public(players[pid])}))
        try:
            while True:
                try:
                    data = q.get(timeout=15)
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
        return super().do_HEAD()

    def do_POST(self):
        path = urlparse(self.path).path
        body = self.json_in()
        if body is None:
            return self.json_out({"error": "bad request"}, 400)
        routes = {
            "/api/join": self.join,
            "/api/propose": self.propose,
            "/api/host/verdict": self.verdict,
            "/api/host/award": self.award,
            "/api/host/rulebook": self.set_rulebook,
            "/api/host/round": self.next_round,
            "/api/host/reset": self.reset,
        }
        fn = routes.get(path)
        if not fn:
            return self.json_out({"error": "not found"}, 404)
        return fn(body)

    def join(self, body):
        name = " ".join(str(body.get("name", "")).split())[:16] or "Player"
        with lock:
            # put the newcomer in the smallest colony
            sizes = [sum(1 for p in players.values() if p["colony"] == c["id"]) for c in COLONIES]
            colony = sizes.index(min(sizes))
            pid = secrets.token_urlsafe(9)
            p = {"pid": pid, "name": name, "colony": colony, "points": START_POINTS, "earned": 0,
                 "frozen": False, "pending": False, "last_change": round_no}
            players[pid] = p
            send({"type": "join", "player": public(p)}, role="host")
            add_feed(f"{name} joined the {COLONIES[colony]['name']} colony", colony)
            push_scores()
            print(f"  + {name} joined {COLONIES[colony]['name']}")
            return self.json_out({"player": public(p), "rulebook": rulebook, "colonies": colony_scores()})

    def propose(self, body):
        pid = body.get("pid")
        rule = body.get("rule")
        with lock:
            p = players.get(pid)
            if not p:
                return self.json_out({"error": "Unknown player — join again."}, 404)
            if not isinstance(rule, dict):
                return self.json_out({"error": "That isn't a rule."}, 400)
            if p["frozen"]:
                return self.json_out({"error": "Your powers are sealed: your score hasn't changed for "
                                               f"{STAGNANT_ROUNDS} rounds. Earn a point to break the seal."}, 403)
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
        global rulebook
        rules = body.get("rules")
        if not isinstance(rules, list):
            return self.json_out({"error": "rules must be a list"}, 400)
        with lock:
            rulebook = rules[:100]
            send({"type": "rulebook", "rules": rulebook}, role="phone")
            return self.json_out({"ok": True})

    def next_round(self, body):
        """A round ended. Anyone whose score hasn't moved for too long gets sealed."""
        global round_no
        with lock:
            round_no += 1
            for p in players.values():
                was = p["frozen"]
                p["frozen"] = round_no - p["last_change"] >= STAGNANT_ROUNDS
                if p["frozen"] and not was:
                    add_feed(f"{p['name']}'s powers are sealed — no score change for {STAGNANT_ROUNDS} rounds",
                             p["colony"])
                push_player(p)
            push_scores()
            return self.json_out({"ok": True, "round": round_no})

    def reset(self, body):
        """New game: everyone back to the starting points (players stay joined)."""
        global round_no
        with lock:
            round_no = 0
            proposals.clear()
            for p in players.values():
                p.update(points=START_POINTS, earned=0, frozen=False, pending=False, last_change=0)
                push_player(p)
            add_feed("A new game begins. Every law is forgotten.")
            push_scores()
            return self.json_out({"ok": True})


def main():
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    ip = lan_ip()
    print()
    print("  LAWS crowd server")
    print(f"  Game screen : http://localhost:{PORT}")
    print(f"  Phones join : http://{ip}:{PORT}/join   (same Wi-Fi)")
    print("  Stop        : Ctrl + C")
    print()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  stopped")
        server.server_close()
        sys.exit(0)


if __name__ == "__main__":
    main()
