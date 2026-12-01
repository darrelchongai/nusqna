// Poll the session state. Only the version number travels when nothing has changed.
function startPolling({ code, client, key, onState, onStatus, everyMs = 2000 }) {
  let v = '', timer = null, failures = 0, stopped = false;
  async function tick() {
    if (stopped) return;
    try {
      const q = new URLSearchParams({ client, v });
      if (key) q.set('key', key);
      const r = await fetch(`/api/sessions/${code}/state?${q}`, { cache: 'no-store' });
      if (r.status === 404) { onStatus('session not found'); return; }
      if (!r.ok) throw new Error(r.status);
      const s = await r.json();
      if (s.now) window.qaSkew = s.now - Date.now(); // lock times are judged on the server's clock
      if (!s.unchanged) { v = s.v; onState(s); }
      failures = 0; onStatus('live');
    } catch { failures++; onStatus('reconnecting…'); }
    timer = setTimeout(tick, Math.min(everyMs * (1 + failures), 15000));
  }
  const refresh = () => { clearTimeout(timer); tick(); };  // call right after the user acts
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  tick();
  return { refresh, stop() { stopped = true; clearTimeout(timer); } };
}
