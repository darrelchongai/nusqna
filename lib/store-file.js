'use strict';
// In-memory store with a JSON snapshot on disk. For running on your own computer.
const fs = require('fs');
const path = require('path');

module.exports = function fileStore(dataFile = path.join(__dirname, '..', 'data.json')) {
  const sessions = new Map(); // code -> { meta, questions: Map(id -> q), ver }
  const cooldowns = new Map();

  try {
    for (const s of JSON.parse(fs.readFileSync(dataFile, 'utf8'))) {
      sessions.set(s.meta.code, {
        meta: s.meta, ver: 1,
        questions: new Map(s.questions.map(q => [q.id, { ...q, voters: new Set(q.voters), noted: new Set(q.noted || []) }])),
      });
    }
  } catch { /* first run */ }

  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const out = [...sessions.values()].map(s => ({
        meta: s.meta,
        questions: [...s.questions.values()].map(q => ({ ...q, voters: [...q.voters], noted: [...q.noted] })),
      }));
      fs.writeFile(dataFile, JSON.stringify(out), () => {});
    }, 500);
  };
  const touch = s => { s.ver++; save(); };

  return {
    async createSession(meta) { sessions.set(meta.code, { meta, ver: 1, questions: new Map() }); save(); },
    async exists(code) { return sessions.has(code); },
    async getMeta(code) { return sessions.get(code)?.meta || null; },
    async version(code) { return sessions.get(code)?.ver ?? null; },
    async snapshot(code) {
      const s = sessions.get(code);
      if (!s) return null;
      return {
        ver: s.ver, meta: s.meta,
        questions: [...s.questions.values()].map(q => ({ ...q, voters: [...q.voters], noted: [...q.noted] })),
      };
    },
    async setLectures(code, lectures) { const s = sessions.get(code); s.meta.lectures = lectures; touch(s); },
    async setOpen(code, open) { const s = sessions.get(code); s.meta.open = open; touch(s); },
    async cooldownOk(code, client, ms) {
      const k = code + client, now = Date.now();
      if (now - (cooldowns.get(k) || 0) < ms) return false;
      cooldowns.set(k, now); return true;
    },
    async addQuestion(code, q) { const s = sessions.get(code); s.questions.set(q.id, { ...q, voters: new Set([q.author]), noted: new Set() }); touch(s); },
    async toggleVote(code, id, client) {
      const s = sessions.get(code), q = s?.questions.get(id);
      if (!q) return false;
      q.voters.has(client) ? q.voters.delete(client) : q.voters.add(client);
      touch(s); return true;
    },
    async toggleNoted(code, id, client) {
      const s = sessions.get(code), q = s?.questions.get(id);
      if (!q) return false;
      q.noted.has(client) ? q.noted.delete(client) : q.noted.add(client);
      touch(s); return true;
    },
    async setAnswered(code, id, answered) {
      const s = sessions.get(code), q = s?.questions.get(id);
      if (!q) return false;
      q.answered = answered; touch(s); return true;
    },
    async getQuestion(code, id) {
      const q = sessions.get(code)?.questions.get(id);
      return q ? { ...q, voters: [...q.voters], noted: [...q.noted] } : null;
    },
    async updateQuestion(code, id, patch) {
      const s = sessions.get(code), q = s?.questions.get(id);
      if (!q) return false;
      Object.assign(q, patch); touch(s); return true;
    },
    async deleteQuestion(code, id) { const s = sessions.get(code); s.questions.delete(id); touch(s); },

    // Used only by scripts/purge-old.js, which asks for approval first. Not reachable from the API.
    async listSessions() {
      return [...sessions.values()].map(s => ({
        code: s.meta.code, title: s.meta.title, createdAt: s.meta.createdAt, questions: s.questions.size,
      }));
    },
    async deleteSession(code) { sessions.delete(code); save(); },
  };
};
