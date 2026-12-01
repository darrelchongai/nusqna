'use strict';
// API shared by the local server (server.js) and the Vercel function (api/index.js).
// Clients poll GET /api/sessions/:code/state?v=<last version>; the server answers
// {unchanged:true} when nothing changed, which keeps polling cheap.
const crypto = require('crypto');
const { screen, LABELS } = require('./moderation');

const MAX_QUESTION = 250, MAX_NAME = 80, MAX_ANSWER = 2000, ASK_COOLDOWN_MS = 5000;
const VER_CACHE_MS = 1000;
// A question is locked for students (no edit, no withdraw) this long after it was posted. The environment
// variable only exists so tests can shorten it; leave it unset for the real 15 minutes.
const LOCK_MS = Number(process.env.QA_LOCK_MINUTES || 15) * 60 * 1000;

function pickStore() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) return { store: require('./store-upstash')(url, token), kind: 'redis' };
  if (process.env.VERCEL) console.warn('No Redis env vars set: data will NOT persist on Vercel.');
  return { store: require('./store-file')(), kind: 'file' };
}
const { store, kind: storeKind } = pickStore();

const rid = (n = 8) => crypto.randomBytes(n).toString('hex');
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
  let c = '';
  for (let i = 0; i < 5; i++) c += alphabet[crypto.randomInt(alphabet.length)];
  return c;
}
// Lecturer sign-in. The passcode lives only in the LECTURER_PASSCODE environment variable.
// Returns the passcode, '' (not set, local use: sign-in is open), or null (not set on Vercel: refuse).
function lecturerPasscode() {
  const p = process.env.LECTURER_PASSCODE;
  if (p) return p;
  return process.env.VERCEL ? null : '';
}
const sha = s => crypto.createHash('sha256').update(String(s ?? '')).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const sign = (exp, passcode) => crypto.createHmac('sha256', passcode).update(String(exp)).digest('hex');
const makeToken = passcode => { const exp = Date.now() + 30 * 60 * 1000; return exp + '.' + sign(exp, passcode); };
function tokenOk(token, passcode) {
  const [exp, sig] = String(token ?? '').split('.');
  return Number(exp) > Date.now() && !!sig && safeEqual(sig, sign(exp, passcode));
}
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
function readBody(req) {
  if (req.body !== undefined && req.body !== null && req.body !== '') // Vercel pre-parses
    return Promise.resolve(typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 10_000) { reject(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// Per-instance caches: host keys never change; the full snapshot is reused until the version moves.
const metaCache = new Map();   // code -> {hostKey, title}
const snapCache = new Map();   // code -> {ver, snap, checkedAt}
async function currentSnapshot(code) {
  const c = snapCache.get(code);
  const now = Date.now();
  if (c && now - c.checkedAt < VER_CACHE_MS) return c.snap;
  const ver = await store.version(code);
  if (ver === null || ver === undefined) { snapCache.delete(code); return null; }
  if (c && String(c.ver) === String(ver)) { c.checkedAt = now; return c.snap; }
  const snap = await store.snapshot(code);
  if (!snap) return null;
  snapCache.set(code, { ver: snap.ver, snap, checkedAt: now });
  return snap;
}
const forget = code => snapCache.delete(code); // call after a write so this instance sees it at once

// A module (one session, one code, one QR) runs for many lectures. Each lecture is a "week" the lecturer starts;
// new questions belong to the latest week. Older sessions have no list and count as a single "Week 1".
const lecturesOf = meta => (meta.lectures && meta.lectures.length) ? meta.lectures : [{ n: 1, label: 'Week 1', startedAt: meta.createdAt }];

// Posting window. A lecture with a schedule (startAt, durationMin) accepts questions from GRACE before it
// starts until GRACE after it ends. The lecturer can override the schedule for the current week
// (lecture.mode 'open' or 'closed'); meta.open === false is the older hard "closed" switch. A lecture with
// no schedule (older weeks, or none set yet) accepts questions at any time.
const GRACE_MS = 30 * 60 * 1000, DEFAULT_LECTURE_MIN = 180;
function postingOf(meta, now = Date.now()) {
  const ls = lecturesOf(meta), cur = ls[ls.length - 1];
  const hardClosed = meta.open === false, mode = cur.mode || '';
  const durationMin = cur.durationMin || DEFAULT_LECTURE_MIN;
  const opensAt = cur.startAt ? cur.startAt - GRACE_MS : 0;
  const closesAt = cur.startAt ? cur.startAt + durationMin * 60000 + GRACE_MS : 0;
  let phase;
  if (hardClosed || mode === 'closed') phase = 'closed';
  else if (mode === 'open' || !opensAt) phase = 'open';
  else phase = now < opensAt ? 'before' : now >= closesAt ? 'after' : 'open';
  return { canPost: phase === 'open', phase, mode, hardClosed, startAt: cur.startAt || 0, durationMin: cur.startAt ? durationMin : 0, opensAt, closesAt, graceMin: GRACE_MS / 60000 };
}
const closedMsg = p => p.phase === 'before' ? 'Questions are not open yet. Posting opens ' + p.graceMin + ' minutes before the lecture starts.'
  : p.phase === 'after' ? 'Questions are closed. Posting ended ' + p.graceMin + ' minutes after the lecture.' : 'Questions are closed for this lecture.';
// Reads a schedule from a request body: {startAt (ms), durationMin}. Returns null when startAt is missing, false when invalid.
function scheduleOf(body) {
  if (body.startAt === undefined || body.startAt === null || body.startAt === '') return null;
  const s = Math.round(Number(body.startAt)), d = body.durationMin === undefined ? DEFAULT_LECTURE_MIN : Math.round(Number(body.durationMin));
  const now = Date.now(), year = 366 * 86400000;
  if (!Number.isFinite(s) || Math.abs(s - now) > 3 * year || !Number.isFinite(d) || d < 15 || d > 720) return false;
  return { startAt: s, durationMin: d };
}

// Shared by the live view and the archive of earlier weeks.
function prepare(snap, client, isHost) {
  // Students see published questions plus their own held or rejected ones. The lecturer's list leaves out
  // questions held for review (they arrive in `review`). Withdrawn questions are hidden but stay in the database.
  const visible = q => {
    if (q.withdrawn) return false;
    if (!isHost && q.author === client) return true;
    return !q.hold && !q.rejected;
  };
  const published = q => !q.withdrawn && !q.rejected && !q.hold;
  const lectures = lecturesOf(snap.meta);
  const currentWeek = lectures[lectures.length - 1].n;
  const weekOf = q => q.week || 1;
  const byId = new Map(snap.questions.map(q => [q.id, q]));
  const followUps = new Map();
  for (const q of snap.questions) if (q.replyTo && published(q)) followUps.set(q.replyTo, (followUps.get(q.replyTo) || 0) + 1);
  const shape = q => {
    const ref = q.replyTo ? byId.get(q.replyTo) : null;
    return {
      id: q.id, text: q.text, name: q.name, createdAt: q.createdAt, lockAt: q.createdAt + LOCK_MS, answered: q.answered,
      answer: q.answered ? (q.answer || '') : '', edited: !!q.editedAt, handUp: !!q.handUp, handUpOk: !!q.handUp && !!q.handUpOk,
      status: q.rejected ? 'rejected' : q.hold ? 'review' : '',
      votes: q.voters.length, voted: q.voters.includes(client), mine: q.author === client,
      noted: (q.noted || []).length, notedByMe: (q.noted || []).includes(client),
      week: weekOf(q), followUps: followUps.get(q.id) || 0,
      replyTo: ref && published(ref) ? { id: ref.id, text: ref.text.slice(0, 140), week: weekOf(ref) } : null,
    };
  };
  return { visible, lectures, currentWeek, weekOf, shape };
}

function view(snap, client, isHost) {
  const { visible, lectures, currentWeek, weekOf, shape } = prepare(snap, client, isHost);
  const all = snap.questions.filter(visible);
  const out = {
    code: snap.meta.code, title: snap.meta.title, open: snap.meta.open, isHost, v: String(snap.ver), now: Date.now(),
    lectures, currentWeek, posting: postingOf(snap.meta),
    // Students get this week's questions here and fetch earlier weeks on demand (/archive); the lecturer gets all weeks.
    questions: (isHost ? all : all.filter(q => weekOf(q) === currentWeek)).map(shape),
  };
  if (!isHost) out.earlierCount = all.filter(q => weekOf(q) !== currentWeek).length;
  if (isHost) {
    out.review = snap.questions.filter(q => q.hold && !q.rejected && !q.withdrawn)
      .sort((x, y) => x.createdAt - y.createdAt)
      .map(q => ({ id: q.id, text: q.text, name: q.name, createdAt: q.createdAt, week: weekOf(q), reason: LABELS[q.flagReason] || 'Flagged for review' }));
  }
  return out;
}

function archiveView(snap, client, isHost) {
  const { visible, lectures, currentWeek, weekOf, shape } = prepare(snap, client, isHost);
  return { now: Date.now(), lectures, currentWeek, questions: snap.questions.filter(visible).filter(q => weekOf(q) < currentWeek).map(shape) };
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  if (parts[1] === 'sessions' && parts.length === 2 && method === 'POST') {
    // Only a signed-in lecturer may start a session (token from /api/lecturer/verify).
    const body = await readBody(req);
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected && !tokenOk(body.token, expected)) return send(res, 401, { error: 'Please sign in as the lecturer first.' });
    let code = newCode();
    while (await store.exists(code)) code = newCode();
    const meta = { code, hostKey: rid(16), title: clean(body.title, 80) || 'Lecture Q&A', open: true, createdAt: Date.now(),
      lectures: [{ n: 1, label: 'Week 1', startedAt: Date.now() }] };
    await store.createSession(meta);
    return send(res, 200, { code, hostKey: meta.hostKey });
  }
  // POST /api/lecturer/verify {passcode} -> {token}. One attempt per 2 seconds per IP.
  if (parts[1] === 'lecturer' && parts[2] === 'verify' && method === 'POST') {
    const body = await readBody(req);
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected === '') return send(res, 200, { token: '' }); // local use with no passcode set
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    if (!(await store.cooldownOk('LOGIN', ip, 2000)))
      return send(res, 429, { error: 'Wait a couple of seconds before trying again.' });
    if (!safeEqual(body.passcode, expected)) return send(res, 401, { error: 'Wrong passcode.' });
    return send(res, 200, { token: makeToken(expected) });
  }
  // GET /api/lecturer/history (header x-lecturer-token) -> sessions grouped by the day students posted.
  // A session that spans several days appears under each day, with only that day's questions.
  if (parts[1] === 'lecturer' && parts[2] === 'history' && method === 'GET') {
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected && !tokenOk(req.headers['x-lecturer-token'], expected)) return send(res, 401, { error: 'Please sign in as the lecturer first.' });
    const list = (await store.listSessions()).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
    const snaps = await Promise.all(list.map(s => store.snapshot(s.code)));
    const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit' });
    const days = new Map(); // 'YYYY-MM-DD' -> sessions
    for (const snap of snaps) {
      if (!snap) continue;
      const byDay = new Map();
      for (const q of snap.questions) {
        const d = dayOf.format(q.createdAt);
        if (!byDay.has(d)) byDay.set(d, []);
        byDay.get(d).push(q);
      }
      if (!byDay.size) byDay.set(dayOf.format(snap.meta.createdAt), []); // empty session: file under its start day
      for (const [d, qs] of byDay) {
        qs.sort((a, b) => a.createdAt - b.createdAt);
        if (!days.has(d)) days.set(d, []);
        days.get(d).push({
          code: snap.meta.code, title: snap.meta.title, hostKey: snap.meta.hostKey, open: snap.meta.open, createdAt: snap.meta.createdAt,
          weeks: lecturesOf(snap.meta).length,
          questions: qs.map(q => ({
            id: q.id, text: q.text, name: q.name, createdAt: q.createdAt, answered: q.answered, votes: q.voters.length,
            answer: q.answer || '', withdrawn: !!q.withdrawn, edited: !!q.editedAt, week: q.week || 1,
            held: !!q.hold, rejected: !!q.rejected, handUp: !!q.handUp, handUpOk: !!q.handUp && !!q.handUpOk, noted: (q.noted || []).length,
          })),
        });
      }
    }
    const out = [...days].sort((a, b) => (a[0] < b[0] ? 1 : -1))
      .map(([date, sessions]) => ({ date, sessions: sessions.sort((a, b) => a.createdAt - b.createdAt) }));
    return send(res, 200, { days: out });
  }
  // GET /api/lecturer/backup (header x-lecturer-token) -> every module with every question, for the lecturer's backup file.
  // Host keys are left out, so the file cannot be used to open a lecturer page.
  if (parts[1] === 'lecturer' && parts[2] === 'backup' && method === 'GET') {
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected && !tokenOk(req.headers['x-lecturer-token'], expected)) return send(res, 401, { error: 'Please sign in as the lecturer first.' });
    const list = (await store.listSessions()).sort((a, b) => a.createdAt - b.createdAt);
    const snaps = await Promise.all(list.map(s => store.snapshot(s.code)));
    const sessions = snaps.filter(Boolean).map(snap => {
      const { hostKey, ...meta } = snap.meta;
      return { meta, questions: snap.questions };
    });
    return send(res, 200, { app: 'nusqna', format: 1, exportedAt: Date.now(), sessions });
  }
  if (parts[1] === 'info' && method === 'GET') {
    const os = require('os');
    const lan = [];
    for (const list of Object.values(os.networkInterfaces()))
      for (const i of list || []) if (i.family === 'IPv4' && !i.internal) lan.push(i.address);
    return send(res, 200, { port: process.env.PORT || 3000, lan: process.env.VERCEL ? [] : lan });
  }
  if (parts[1] !== 'sessions' || !parts[2]) return send(res, 404, { error: 'Not found' });

  const code = parts[2].toUpperCase();
  const action = parts[3];
  let meta = metaCache.get(code);
  if (!meta) {
    meta = await store.getMeta(code);
    if (!meta) return send(res, 404, { error: 'No session with that code' });
    metaCache.set(code, { hostKey: meta.hostKey, title: meta.title });
  }
  const hostKey = url.searchParams.get('key') || req.headers['x-host-key'];
  const isHost = !!hostKey && hostKey === meta.hostKey;

  if (!action && method === 'GET') return send(res, 200, { code, title: meta.title });

  // GET /state?client=..&v=..
  if (action === 'state' && method === 'GET') {
    const client = clean(url.searchParams.get('client'), 64);
    const snap = await currentSnapshot(code);
    if (!snap) return send(res, 404, { error: 'No session with that code' });
    if (url.searchParams.get('v') === String(snap.ver)) return send(res, 200, { unchanged: true, now: Date.now() });
    return send(res, 200, view(snap, client, isHost));
  }

  // GET /archive?client=.. : the questions of earlier weeks, loaded on demand so the live poll stays small.
  if (action === 'archive' && method === 'GET') {
    const client = clean(url.searchParams.get('client'), 64);
    const snap = await currentSnapshot(code);
    if (!snap) return send(res, 404, { error: 'No session with that code' });
    return send(res, 200, archiveView(snap, client, isHost));
  }

  if (action === 'questions' && parts.length === 4 && method === 'POST') {
    const body = await readBody(req);
    const client = clean(body.client, 64);
    const text = clean(body.text, MAX_QUESTION);
    if (!client) return send(res, 400, { error: 'Missing client id' });
    if (!text) return send(res, 400, { error: 'Please type a question' });
    if (clean(body.name, MAX_NAME).length < 2) return send(res, 400, { error: 'Please enter your name as registered with the school' });
    const snap = await currentSnapshot(code);
    if (!snap) return send(res, 404, { error: 'No session with that code' });
    const posting = postingOf(snap.meta);
    if (!posting.canPost) return send(res, 403, { error: closedMsg(posting) });
    // A follow-up may point at any published question of the module, from this week or an earlier one.
    let replyTo = '';
    if (body.replyTo) {
      const ref = snap.questions.find(x => x.id === String(body.replyTo).slice(0, 32));
      if (!ref || ref.withdrawn || ref.rejected || ref.hold) return send(res, 400, { error: 'That earlier question is no longer available.' });
      replyTo = ref.id;
    }
    if (!(await store.cooldownOk(code, client, ASK_COOLDOWN_MS)))
      return send(res, 429, { error: 'Please wait a few seconds before asking another question' });
    // Questions with vulgar, hateful or threatening language are held for the lecturer to approve or reject.
    const name = clean(body.name, MAX_NAME);
    const flag = screen(text) || screen(name);
    const lectures = lecturesOf(snap.meta);
    await store.addQuestion(code, { id: rid(4), text, name, author: client, createdAt: Date.now(), answered: false,
      week: lectures[lectures.length - 1].n, replyTo,
      hold: !!flag, flagReason: flag ? flag.category : '' });
    forget(code);
    return send(res, 200, { ok: true, held: !!flag });
  }

  if (action === 'questions' && parts[5] === 'vote' && method === 'POST') {
    const body = await readBody(req);
    const client = clean(body.client, 64);
    if (!client || !(await store.toggleVote(code, parts[4], client))) return send(res, 404, { error: 'Not found' });
    forget(code);
    return send(res, 200, { ok: true });
  }

  // "Noted": a student ticks this on an answer to show they have read it. A toggle, one per student.
  if (action === 'questions' && parts[5] === 'noted' && method === 'POST') {
    const body = await readBody(req);
    const client = clean(body.client, 64);
    const q = client ? await store.getQuestion(code, parts[4]) : null;
    if (!q || q.withdrawn || q.hold || q.rejected || !q.answered || !q.answer) return send(res, 404, { error: 'Not found' });
    await store.toggleNoted(code, q.id, client);
    forget(code);
    return send(res, 200, { ok: true });
  }

  // Hand up: the author marks their own question as one they also asked out loud in class. A toggle.
  if (action === 'questions' && parts[5] === 'handup' && method === 'POST') {
    const body = await readBody(req);
    const client = clean(body.client, 64);
    const q = client ? await store.getQuestion(code, parts[4]) : null;
    if (!q || q.withdrawn || q.rejected) return send(res, 404, { error: 'Not found' });
    if (q.author !== client) return send(res, 403, { error: 'You can only change your own questions.' });
    await store.updateQuestion(code, q.id, { handUp: !q.handUp, handUpOk: false }); // any change by the student clears the lecturer's tick
    forget(code);
    return send(res, 200, { ok: true });
  }

  // Students can edit or withdraw only their own question, and only until it is answered.
  // Withdrawing hides it; the text stays in the database. Edits keep the earlier wording.
  if (action === 'questions' && (parts[5] === 'edit' || parts[5] === 'withdraw') && method === 'POST') {
    const body = await readBody(req);
    const client = clean(body.client, 64);
    const q = client ? await store.getQuestion(code, parts[4]) : null;
    if (!q || q.withdrawn) return send(res, 404, { error: 'Not found' });
    if (q.author !== client) return send(res, 403, { error: 'You can only change your own questions.' });
    if (q.rejected) return send(res, 409, { error: 'The lecturer did not publish this question, so it can no longer be changed.' });
    if (q.answered) return send(res, 409, { error: 'This question has been answered, so it can no longer be changed.' });
    if (Date.now() - q.createdAt >= LOCK_MS) return send(res, 409, { error: 'Locked: a question can only be changed for ' + Math.round(LOCK_MS / 60000) + ' minutes after it is posted.' });
    let held = false;
    if (parts[5] === 'withdraw') {
      await store.updateQuestion(code, q.id, { withdrawn: true, withdrawnAt: Date.now() });
    } else {
      const snap = await currentSnapshot(code);
      if (snap && !postingOf(snap.meta).canPost) return send(res, 403, { error: closedMsg(postingOf(snap.meta)) });
      const text = clean(body.text, MAX_QUESTION);
      if (!text) return send(res, 400, { error: 'Please type a question' });
      const flag = screen(text) || screen(q.name);
      if (text !== q.text || !!flag !== !!q.hold)
        await store.updateQuestion(code, q.id, {
          text, editedAt: Date.now(), prevTexts: [...(q.prevTexts || []), q.text].slice(-5),
          hold: !!flag, flagReason: flag ? flag.category : '',
        });
      held = !!flag;
    }
    forget(code);
    return send(res, 200, { ok: true, held });
  }

  // ----- lecturer only -----
  if (!isHost) return send(res, 403, { error: 'Lecturer key required' });

  // GET /export: every question of the module, all weeks, including held, rejected and withdrawn ones, with
  // answers and counts, for the lecturer's Excel download. Author ids and voter ids are left out.
  if (action === 'export' && method === 'GET') {
    const snap = await store.snapshot(code);
    if (!snap) return send(res, 404, { error: 'No session with that code' });
    const byId = new Map(snap.questions.map(q => [q.id, q]));
    const questions = snap.questions.slice().sort((a, b) => a.createdAt - b.createdAt).map(q => {
      const ref = q.replyTo ? byId.get(q.replyTo) : null;
      return {
        week: q.week || 1, createdAt: q.createdAt, name: q.name || '', text: q.text,
        status: q.withdrawn ? 'Withdrawn by student' : q.rejected ? 'Rejected by lecturer' : q.hold ? 'Held for review' : 'Published',
        votes: q.voters.length, answered: !!q.answered, answer: q.answer || '', answeredAt: q.answeredAt || 0,
        noted: (q.noted || []).length, handUp: !!q.handUp, handUpOk: !!q.handUp && !!q.handUpOk,
        edited: !!q.editedAt, earlierWording: (q.prevTexts || []).join(' | '),
        followUpTo: ref ? ref.text : '', flagReason: q.flagReason || '',
      };
    });
    return send(res, 200, { code, title: snap.meta.title, createdAt: snap.meta.createdAt, lectures: lecturesOf(snap.meta), exportedAt: Date.now(), questions });
  }

  // Delete a whole module with all its weeks and questions. Permanent, so it needs the lecturer's session key,
  // a signed-in lecturer (passcode token) and an explicit ?confirm=delete after the lecturer approved it.
  if (!action && method === 'DELETE') {
    if (url.searchParams.get('confirm') !== 'delete')
      return send(res, 400, { error: 'Deleting needs confirmation (add ?confirm=delete after the lecturer approves)' });
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected && !tokenOk(req.headers['x-lecturer-token'], expected))
      return send(res, 401, { error: 'Deleting needs the lecturer passcode. Sign in again.' });
    await store.deleteSession(code);
    metaCache.delete(code);
    forget(code);
    return send(res, 200, { ok: true });
  }

  // Start the next week (lecture) of the module. The code and QR stay the same; new questions go under the new week.
  if (action === 'lectures' && method === 'POST') {
    const body = await readBody(req);
    const fresh = await store.getMeta(code);
    const lectures = lecturesOf(fresh);
    const n = lectures[lectures.length - 1].n + 1;
    const sched = scheduleOf(body);
    if (sched === false) return send(res, 400, { error: 'Check the lecture date, time and length.' });
    // With a schedule, the week is labelled with the lecture's own date.
    const next = [...lectures, { n, label: clean(body.label, 40) || ('Week ' + n), startedAt: sched ? sched.startAt : Date.now(), ...(sched || {}) }];
    await store.setLectures(code, next);
    forget(code);
    return send(res, 200, { ok: true, lectures: next });
  }

  // Change the current week's schedule and/or override it: mode 'open' (post now), 'closed', or '' (follow the schedule).
  if (action === 'schedule' && method === 'POST') {
    const body = await readBody(req);
    const lectures = [...lecturesOf(await store.getMeta(code))];
    const cur = { ...lectures[lectures.length - 1] };
    if (body.mode !== undefined) {
      if (!['', 'open', 'closed'].includes(body.mode)) return send(res, 400, { error: 'Unknown mode.' });
      if (body.mode) cur.mode = body.mode; else delete cur.mode;
    }
    const sched = scheduleOf(body);
    if (sched === false) return send(res, 400, { error: 'Check the lecture date, time and length.' });
    if (sched) Object.assign(cur, sched, { startedAt: sched.startAt });
    lectures[lectures.length - 1] = cur;
    await store.setLectures(code, lectures);
    forget(code);
    return send(res, 200, { ok: true, posting: postingOf({ ...(await store.getMeta(code)) }) });
  }

  // Approve or reject a question held by the language screen. Rejected questions stay in the database.
  if (action === 'questions' && parts[5] === 'review' && method === 'POST') {
    const body = await readBody(req);
    const q = await store.getQuestion(code, parts[4]);
    if (!q || q.withdrawn || !q.hold || q.rejected) return send(res, 404, { error: 'Not found' });
    if (body.decision !== 'approve' && body.decision !== 'reject') return send(res, 400, { error: 'Choose approve or reject.' });
    await store.updateQuestion(code, q.id, body.decision === 'approve'
      ? { hold: false, reviewedAt: Date.now() }
      : { hold: false, rejected: true, reviewedAt: Date.now() });
    forget(code);
    return send(res, 200, { ok: true });
  }

  // The lecturer's tick next to a student's hand-up: confirms the student really asked it in class.
  // Only possible while the student's hand-up is set. A toggle.
  if (action === 'questions' && parts[5] === 'handupok' && method === 'POST') {
    const body = await readBody(req);
    const q = await store.getQuestion(code, parts[4]);
    if (!q || q.withdrawn || q.rejected || !q.handUp) return send(res, 404, { error: 'Not found' });
    await store.updateQuestion(code, q.id, { handUpOk: !!body.ok, handUpOkAt: body.ok ? Date.now() : 0 });
    forget(code);
    return send(res, 200, { ok: true });
  }

  // Write or edit the lecturer's answer. A non-empty answer also marks the question answered.
  if (action === 'questions' && parts[5] === 'answer' && method === 'POST') {
    const body = await readBody(req);
    const answer = String(body.answer ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_ANSWER);
    const q = await store.getQuestion(code, parts[4]);
    if (!q || q.withdrawn) return send(res, 404, { error: 'Not found' });
    await store.updateQuestion(code, q.id, { answer, answered: q.answered || !!answer, answeredAt: Date.now() });
    forget(code);
    return send(res, 200, { ok: true });
  }

  if (action === 'questions' && parts[5] === 'answered' && method === 'POST') {
    const body = await readBody(req);
    if (!(await store.setAnswered(code, parts[4], !!body.answered))) return send(res, 404, { error: 'Not found' });
    forget(code);
    return send(res, 200, { ok: true });
  }
  if (action === 'questions' && parts[4] && !parts[5] && method === 'DELETE') {
    // Deleting is permanent, so the caller must state that the lecturer approved it.
    if (url.searchParams.get('confirm') !== 'delete')
      return send(res, 400, { error: 'Deleting needs confirmation (add ?confirm=delete after the lecturer approves)' });
    // Deleting is lecturer-only: the session key alone (it sits in the page address) is not enough.
    const expected = lecturerPasscode();
    if (expected === null) return send(res, 503, { error: 'The lecturer passcode has not been set up on the server yet.' });
    if (expected && !tokenOk(req.headers['x-lecturer-token'], expected))
      return send(res, 401, { error: 'Deleting needs the lecturer passcode. Sign in again.' });
    await store.deleteQuestion(code, parts[4]);
    forget(code);
    return send(res, 200, { ok: true });
  }
  if (action === 'open' && method === 'POST') {
    const body = await readBody(req);
    await store.setOpen(code, !!body.open);
    forget(code);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found' });
}

async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    // On Vercel, vercel.json rewrites /api/* to /api/index?__p=<rest of path>.
    const p = url.searchParams.get('__p');
    if (p !== null) { url.pathname = '/api/' + p; url.searchParams.delete('__p'); }
    await handleApi(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 400, { error: 'Bad request' }); else res.end();
  }
}

module.exports = { handler, storeKind, store };
