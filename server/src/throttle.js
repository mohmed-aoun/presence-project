// Slows down password guessing: after "max" wrong tries for the same key, wait "windowSec".
// Kept in memory (one app process), so restarting the app clears it.
export function createThrottle() {
  const failures = new Map(); // key -> { count, until }
  const entry = (key) => {
    const e = failures.get(key);
    if (e && e.until <= Date.now()) { failures.delete(key); return null; }
    return e || null;
  };
  return {
    blocked: (key, max) => (entry(key)?.count || 0) >= max,
    fail(key, windowSec) {
      if (failures.size > 5000) for (const k of failures.keys()) entry(k);
      const e = entry(key) || { count: 0, until: Date.now() + windowSec * 1000 };
      e.count++;
      failures.set(key, e);
    },
    clear: (key) => failures.delete(key),
    clearPrefix(prefix) { for (const k of failures.keys()) if (k.startsWith(prefix)) failures.delete(k); },
  };
}
