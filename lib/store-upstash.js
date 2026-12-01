'use strict';
// Redis store over the Upstash REST API (no dependencies). Works on Vercel, where
// server memory does not survive between requests.
//
// Retention: nothing here ever expires on its own. Data is only removed by a person,
// after explicit approval (see deleteQuestion's confirm check in handler.js and
// scripts/purge-old.js). The only expiring key is the 5-second ask cooldown, which is
// a rate-limit marker, not stored data.
//
// Keys (format 2, used by every new session; s:{code} has fmt = "2"):
//   s:{code}    hash   title, hostKey, open, createdAt, fmt
//   q:{code}    hash   questionId -> JSON {id,text,name,author,createdAt,answered,...}
//   V:{code}    set    "questionId:clientId" for every upvote of the session
//   N:{code}    set    "questionId:clientId" for every "Noted" tick of the session
//   ver:{code}  int    bumped on every change (cheap "has anything changed?" check)
//   cd:{code}:{c}  string  ask cooldown (SET NX PX)
// All votes of a session sit in ONE set, so reading a session costs 5 commands however many
// questions it has. (Format 1, older sessions: one set per question, v:{code}:{id} and
// n:{code}:{id}. They are still read and written correctly, just at a higher command cost.)
module.exports = function upstashStore(url, token) {
  url = url.replace(/\/$/, '');
  async function run(cmds) { // cmds: array of arrays; returns array of results
    const r = await fetch(url + '/pipeline', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
    });
    if (!r.ok) throw new Error('Redis error ' + r.status);
    const out = await r.json();
    for (const o of out) if (o.error) throw new Error('Redis: ' + o.error);
    return out.map(o => o.result);
  }
  const one = async cmd => (await run([cmd]))[0];
  const bump = code => ['INCR', `ver:${code}`];
  const pairs = flat => { const o = {}; for (let i = 0; i < flat.length; i += 2) o[flat[i]] = flat[i + 1]; return o; };
  const metaOf = (code, h) => ({ code, title: h.title, hostKey: h.hostKey, open: h.open === '1', createdAt: Number(h.createdAt), fmt: h.fmt || '1', lectures: h.lectures ? JSON.parse(h.lectures) : undefined });

  // Which key format a session uses. Cached per server instance (it never changes for a session).
  const fmtCache = new Map();
  const fmtOf = async code => {
    if (fmtCache.has(code)) return fmtCache.get(code);
    const f = (await one(['HGET', `s:${code}`, 'fmt'])) || '1';
    fmtCache.set(code, f);
    return f;
  };
  const group = members => { // ["qid:client", ...] -> Map(qid -> [client, ...])
    const m = new Map();
    for (const x of members || []) {
      const i = x.indexOf(':');
      const id = x.slice(0, i);
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(x.slice(i + 1));
    }
    return m;
  };
  // Toggle membership in a per-session set (format 2) or per-question set (format 1).
  const toggle = async (code, id, client, setLetter) => {
    if (!(await one(['HEXISTS', `q:${code}`, id]))) return false;
    const fmt = await fmtOf(code);
    const key = fmt === '2' ? `${setLetter}:${code}` : `${setLetter.toLowerCase()}:${code}:${id}`;
    const member = fmt === '2' ? `${id}:${client}` : client;
    const removed = await one(['SREM', key, member]);
    await run(removed ? [bump(code)] : [['SADD', key, member], bump(code)]);
    return true;
  };

  return {
    async createSession(m) {
      await run([
        ['HSET', `s:${m.code}`, 'title', m.title, 'hostKey', m.hostKey, 'open', '1', 'createdAt', String(m.createdAt), 'fmt', '2', 'lectures', JSON.stringify(m.lectures || [])],
        ['SET', `ver:${m.code}`, 1],
      ]);
      fmtCache.set(m.code, '2');
    },
    async exists(code) { return (await one(['EXISTS', `s:${code}`])) === 1; },
    async getMeta(code) {
      const h = pairs(await one(['HGETALL', `s:${code}`]));
      return h.hostKey ? metaOf(code, h) : null;
    },
    async version(code) { return one(['GET', `ver:${code}`]); },
    async snapshot(code) {
      const [flatMeta, flatQ, ver, vAll, nAll] = await run([
        ['HGETALL', `s:${code}`], ['HGETALL', `q:${code}`], ['GET', `ver:${code}`],
        ['SMEMBERS', `V:${code}`], ['SMEMBERS', `N:${code}`],
      ]);
      const h = pairs(flatMeta);
      if (!h.hostKey) return null;
      const meta = metaOf(code, h);
      fmtCache.set(code, meta.fmt);
      const qs = Object.values(pairs(flatQ)).map(j => JSON.parse(j));
      if (meta.fmt === '2') {
        const vm = group(vAll), nm = group(nAll);
        qs.forEach(q => { q.voters = vm.get(q.id) || []; q.noted = nm.get(q.id) || []; });
      } else { // older sessions: one set per question
        const sets = qs.length ? await run(qs.flatMap(q => [['SMEMBERS', `v:${code}:${q.id}`], ['SMEMBERS', `n:${code}:${q.id}`]])) : [];
        qs.forEach((q, i) => { q.voters = sets[2 * i]; q.noted = sets[2 * i + 1]; });
      }
      return { ver, meta, questions: qs };
    },
    async setLectures(code, lectures) { await run([['HSET', `s:${code}`, 'lectures', JSON.stringify(lectures)], bump(code)]); },
    async setOpen(code, open) { await run([['HSET', `s:${code}`, 'open', open ? '1' : '0'], bump(code)]); },
    async cooldownOk(code, client, ms) {
      return (await one(['SET', `cd:${code}:${client}`, 1, 'PX', ms, 'NX'])) === 'OK';
    },
    async addQuestion(code, q) {
      const { voters, noted, ...plain } = q;
      const fmt = await fmtOf(code);
      await run([
        ['HSET', `q:${code}`, q.id, JSON.stringify(plain)],
        fmt === '2' ? ['SADD', `V:${code}`, `${q.id}:${q.author}`] : ['SADD', `v:${code}:${q.id}`, q.author],
        bump(code),
      ]);
    },
    toggleVote(code, id, client) { return toggle(code, id, client, 'V'); },
    toggleNoted(code, id, client) { return toggle(code, id, client, 'N'); },
    async setAnswered(code, id, answered) {
      const j = await one(['HGET', `q:${code}`, id]);
      if (!j) return false;
      const q = JSON.parse(j); q.answered = answered;
      await run([['HSET', `q:${code}`, id, JSON.stringify(q)], bump(code)]);
      return true;
    },
    async getQuestion(code, id) {
      const j = await one(['HGET', `q:${code}`, id]);
      return j ? JSON.parse(j) : null;
    },
    async updateQuestion(code, id, patch) {
      const j = await one(['HGET', `q:${code}`, id]);
      if (!j) return false;
      await run([['HSET', `q:${code}`, id, JSON.stringify({ ...JSON.parse(j), ...patch })], bump(code)]);
      return true;
    },
    async deleteQuestion(code, id) {
      if ((await fmtOf(code)) !== '2') {
        await run([['HDEL', `q:${code}`, id], ['DEL', `v:${code}:${id}`, `n:${code}:${id}`], bump(code)]);
        return;
      }
      const [vAll, nAll] = await run([['SMEMBERS', `V:${code}`], ['SMEMBERS', `N:${code}`]]);
      const prefix = id + ':';
      const vs = vAll.filter(x => x.startsWith(prefix)), ns = nAll.filter(x => x.startsWith(prefix));
      const cmds = [['HDEL', `q:${code}`, id]];
      if (vs.length) cmds.push(['SREM', `V:${code}`, ...vs]);
      if (ns.length) cmds.push(['SREM', `N:${code}`, ...ns]);
      cmds.push(bump(code));
      await run(cmds);
    },

    // Used only by scripts/purge-old.js, which asks for approval first. Not reachable from the API.
    async listSessions() {
      const codes = [];
      let cursor = '0';
      do {
        const [next, keys] = await one(['SCAN', cursor, 'MATCH', 's:*', 'COUNT', 200]);
        cursor = String(next);
        for (const k of keys) codes.push(k.slice(2));
      } while (cursor !== '0');
      if (!codes.length) return [];
      const res = await run(codes.flatMap(c => [['HGETALL', `s:${c}`], ['HLEN', `q:${c}`]]));
      return codes.map((c, i) => {
        const h = pairs(res[2 * i]);
        return { code: c, title: h.title, createdAt: Number(h.createdAt), questions: res[2 * i + 1] };
      });
    },
    async deleteSession(code) {
      const fmt = await fmtOf(code);
      const keys = [`s:${code}`, `q:${code}`, `ver:${code}`, `V:${code}`, `N:${code}`];
      if (fmt !== '2') {
        const ids = await one(['HKEYS', `q:${code}`]);
        for (const id of ids) keys.push(`v:${code}:${id}`, `n:${code}:${id}`);
      }
      await run([['DEL', ...keys]]);
      fmtCache.delete(code);
    },
  };
};
