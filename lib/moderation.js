'use strict';
// Baseline language screen for student questions.
//
// It is deliberately simple and WILL miss things (context, new slang, spelling tricks). What it flags is
// held for the lecturer to approve or reject before other students see it. Anything it misses can still be
// hidden by the lecturer. To get a smarter check later, replace screen() and keep its return shape.
//
// screen(text) -> null (looks fine) or { category: 'vulgar' | 'hate' | 'threat' }

// Matched at the START or END of a word, so "fucking" and "bullshit" are caught but "class" is not.
const STEMS = {
  vulgar: ['fuck', 'shit', 'cunt', 'bitch', 'wank', 'bastard', 'asshole', 'dickhead', 'whore', 'slut', 'bollock', 'cibai', 'chibai', 'cheebai', 'lanjiao', 'kanasai'],
  hate: ['faggot', 'tranny'],
};
// Whole words only.
const WORDS = {
  vulgar: ['ass', 'arse', 'dick', 'cock', 'piss', 'prick', 'twat', 'knn'],
  hate: ['nigger', 'niggers', 'nigga', 'niggas', 'chink', 'chinks', 'gook', 'gooks', 'spic', 'spics', 'kike', 'kikes', 'paki', 'pakis', 'coon', 'coons', 'fag', 'fags', 'dyke', 'retard', 'retarded', 'retards'],
};
// Innocent words that begin or end with a stem.
const ALLOW = new Set(['shiitake', 'shitake', 'shitzu', 'wankel']);
// Phrases, checked on the normalised text.
const THREATS = /\b(kill (your|ur)self|go (and )?die|kys|hope you die|i (will|ll) kill|you should die)\b/;

const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

function normalise(s) {
  return String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[01345 7@$!]/g, c => LEET[c] ?? c)
    .replace(/(.)\1{2,}/g, '$1'); // "fuuuck" -> "fuck"
}

function classify(token) {
  if (!token || ALLOW.has(token)) return null;
  for (const cat of Object.keys(WORDS)) if (WORDS[cat].includes(token)) return cat;
  for (const cat of Object.keys(STEMS)) for (const stem of STEMS[cat]) if (token.startsWith(stem) || token.endsWith(stem)) return cat;
  return null;
}

function screen(text) {
  const norm = normalise(text);
  if (THREATS.test(norm)) return { category: 'threat' };
  const tokens = norm.split(/[^a-z]+/).filter(Boolean);
  for (const t of tokens) { const c = classify(t); if (c) return { category: c }; }
  // Letters spread out like "f u c k" or "f.u.c.k": join runs of single letters and look again.
  let run = '';
  for (const t of [...tokens, '']) {
    if (t.length === 1) { run += t; continue; }
    if (run.length >= 3) {
      for (const cat of Object.keys(STEMS)) for (const stem of STEMS[cat]) if (run.includes(stem)) return { category: cat };
      const c = classify(run); if (c) return { category: c };
    }
    run = '';
  }
  return null;
}

const LABELS = { vulgar: 'Possible vulgar language', hate: 'Possible hate speech', threat: 'Possible threat or harassment' };

module.exports = { screen, LABELS };
