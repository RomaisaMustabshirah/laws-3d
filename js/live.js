// live.js — live updates from the server, through any kind of link.
//
// On the same Wi-Fi the server streams updates (Server-Sent Events). Some links can't stream:
// Cloudflare's free quick tunnels (python server.py --online) hold the stream back. So if nothing
// arrives within a few seconds, this switches to asking the server for updates every second instead.
// Every page that listens (phone, runner, big screen) goes through here and gets the same messages.

const FIRST_MESSAGE_WAIT = 4000;   // ms: the server always greets a new listener straight away
const POLL_EVERY = 1000;           // ms between requests when polling

export function openLive(params, onMessage) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null)).toString();
  let closed = false;
  let es = null;
  let pollTimer = null;
  let cid = null;
  let gotStream = false;

  const deliver = (msg) => {
    if (!closed) onMessage(msg);
  };

  function startPolling() {
    if (closed || pollTimer !== null) return;
    if (es) { es.close(); es = null; }
    const tick = async () => {
      if (closed) return;
      try {
        const url = `/api/poll?${query}${cid ? `&cid=${encodeURIComponent(cid)}` : ''}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          cid = data.cid;
          for (const msg of data.messages || []) deliver(msg);
        }
      } catch (e) {
        // offline for a moment: try again next tick
      }
      if (!closed) pollTimer = setTimeout(tick, POLL_EVERY);
    };
    pollTimer = 0;
    tick();
  }

  // links that can't stream: go straight to polling
  if (typeof EventSource === 'undefined' || /\.trycloudflare\.com$/.test(location.hostname)) {
    startPolling();
  } else {
    es = new EventSource(`/api/events?${query}`);
    es.onmessage = (e) => {
      gotStream = true;
      deliver(JSON.parse(e.data));
    };
    // nothing came through: the link is holding the stream back
    setTimeout(() => { if (!gotStream) startPolling(); }, FIRST_MESSAGE_WAIT);
  }

  return {
    close() {
      closed = true;
      if (es) es.close();
      if (pollTimer) clearTimeout(pollTimer);
    },
  };
}
