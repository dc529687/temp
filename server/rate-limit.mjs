/* server/rate-limit.mjs — Bounded O(1)-eviction sliding-window rate limiter */
export function createRateLimiter({ perMin, perHour, maxEntries = 5000 }) {
  const hits = new Map();
  return function isRateLimited(key) {
    const k = String(key || "unknown"), now = Date.now(), hourAgo = now - 3_600_000, minAgo = now - 60_000;
    const prev = hits.get(k);
    let list;
    if (!prev || !prev.length) list = [];
    else if (prev[0] > hourAgo) list = prev;
    else {
      let cut = 0;
      while (cut < prev.length && prev[cut] <= hourAgo) cut++;
      list = cut < prev.length ? prev.slice(cut) : [];
    }
    let minCount = 0;
    for (let i = list.length - 1; i >= 0 && list[i] > minAgo; i--) minCount++;
    if (prev) hits.delete(k);
    if (minCount >= perMin || list.length >= perHour) { hits.set(k, list); return true; }
    list.push(now);
    hits.set(k, list);
    while (hits.size > maxEntries) hits.delete(hits.keys().next().value);
    return false;
  };
}
