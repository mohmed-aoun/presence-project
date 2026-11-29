// Finding a student by name, forgiving about word order, accents, capitals and small typos.

// "Bénali  AMINE" -> ['benali', 'amine']. Also unifies the common Arabic spelling variants.
export function nameTokens(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')             // accents and Arabic vowel marks (also splits أ إ آ into a bare alef)
    .replace(/ـ/g, '')             // Arabic stretching character
    .replace(/ى/g, 'ي')       // alef maqsura -> ya
    .replace(/ة/g, 'ه')       // ta marbuta -> ha
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// Two names are "the same person on the list" if they have the same words in any order.
export const nameKey = (text) => nameTokens(text).sort().join(' ');

// Smallest number of typos between the typed word and the START of a name word.
function prefixDistance(typed, word) {
  let prev2 = null;
  let prev = Array.from({ length: word.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const row = [i];
    for (let j = 1; j <= word.length; j++) {
      const cost = typed[i - 1] === word[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && typed[i - 1] === word[j - 2] && typed[i - 2] === word[j - 1]) {
        d = Math.min(d, prev2[j - 2] + 1);   // two letters swapped
      }
      row.push(d);
    }
    prev2 = prev;
    prev = row;
  }
  return Math.min(...prev);
}

const allowedTypos = (len) => (len >= 7 ? 2 : len >= 4 ? 1 : 0);

// Each typed word must match a different word of the name. Returns the typo count, or null.
function score(typed, words, used = new Set(), i = 0) {
  if (i === typed.length) return 0;
  let best = null;
  words.forEach((w, k) => {
    if (used.has(k)) return;
    const d = w.startsWith(typed[i]) ? 0 : prefixDistance(typed[i], w);
    if (d > allowedTypos(typed[i].length)) return;
    used.add(k);
    const rest = score(typed, words, used, i + 1);
    used.delete(k);
    if (rest !== null && (best === null || d + rest < best)) best = d + rest;
  });
  return best;
}

export function searchNames(query, people, limit = 6) {
  const typed = nameTokens(query).slice(0, 5);
  const joined = typed.join('');
  if (joined.length < 2) return [];
  const found = [];
  for (const p of people) {
    const words = nameTokens(p.full_name);
    let s = score(typed, words);
    // "elhadj" typed for "El Hadj" (and the reverse).
    if (s === null && joined.length >= 4) {
      if (words.some((_, k) => words.slice(k).join('').startsWith(joined))) s = 0;
    }
    if (s !== null) found.push({ p, s });
  }
  // Exact matches hide the fuzzy ones, so a correct spelling gives a short list.
  const best = Math.min(...found.map((f) => f.s));
  return found
    .filter((f) => f.s <= best + (best === 0 ? 0 : 1))
    .sort((a, b) => a.s - b.s || a.p.full_name.localeCompare(b.p.full_name, 'fr'))
    .slice(0, limit)
    .map((f) => f.p);
}
