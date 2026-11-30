// Name matching for check-in. Students type their name in many ways:
// "Benali Amine", "amine BENALI ", "Amine Benaly". We compare words, ignoring order,
// accents, capitals and punctuation, and tolerate one typo in longer words.

export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')   // remove accents: é -> e
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, ' ')            // keep latin letters, digits, arabic letters
    .trim();
}

export const words = (s) => normalize(s).split(' ').filter(Boolean);

// Same key for "Amine Benali" and "BENALI amine": used to recognise the same person.
export const nameKey = (s) => words(s).sort().join(' ');

// Number of single-letter edits between two strings (Levenshtein).
export function distance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// How well one typed word matches one word of a name (0 = not at all).
function wordScore(typed, word) {
  if (typed === word) return 3;
  if (word.startsWith(typed)) return 2;                                   // "ben" -> "benali"
  if (typed.length >= 4 && distance(typed, word) <= 1) return 1.5;        // "benaly" -> "benali"
  if (typed.length >= 5 && distance(typed, word.slice(0, typed.length)) <= 1) return 1; // "benal" typo prefix
  return 0;
}

// People whose name matches the query, best first. EVERY typed word must match a different
// word of the name. Needs at least 3 letters, so nobody can pull the whole list out.
export function suggest(query, people, limit = 6) {
  const typed = words(query);
  if (typed.join('').length < 3) return [];
  const found = [];
  for (const p of people) {
    const nameWords = words(p.full_name);
    const used = new Set();
    let score = 0;
    let ok = true;
    for (const w of typed) {
      let best = 0;
      let at = -1;
      nameWords.forEach((nw, i) => {
        if (used.has(i)) return;
        const s = wordScore(w, nw);
        if (s > best) { best = s; at = i; }
      });
      if (!best) { ok = false; break; }
      used.add(at);
      score += best;
    }
    if (ok) found.push({ p, score: score - nameWords.length * 0.01 });
  }
  return found
    .sort((a, b) => b.score - a.score || a.p.full_name.localeCompare(b.p.full_name))
    .slice(0, limit)
    .map((x) => x.p);
}

// Pairs of names so close that they may be the same person written twice (for the admin to review).
export function similarPairs(names, maxPairs = 20) {
  const keys = names.map((n) => ({ n, k: nameKey(n) }));
  const out = [];
  for (let i = 0; i < keys.length && out.length < maxPairs; i++) {
    for (let j = i + 1; j < keys.length && out.length < maxPairs; j++) {
      if (keys[i].k !== keys[j].k && distance(keys[i].k, keys[j].k) <= 2) out.push([keys[i].n, keys[j].n]);
    }
  }
  return out;
}
