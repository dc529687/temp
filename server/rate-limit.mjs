/* server/rate-limit.mjs
 * Bounded O(1)-eviction sliding-window rate limiter (per-minute and per-hour).
 */

export function createRateLimiter({ perMin, perHour, maxEntries = 5000 }) {
  const hits = new Map();

  return function isRateLimited(key) {
    const k = String(key || "unknown");
    const now = Date.now();
    const hourAgo = now - 3_600_000;
    const minAgo = now - 60_000;

    const prev = hits.get(k);
    const list = prev ? prev.filter((t) => t > hourAgo) : [];
    let minCount = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] > minAgo) minCount++;
      else break;
    }

    // Refresh LRU order in O(1)
    if (prev) hits.delete(k);

    if (minCount >= perMin || list.length >= perHour) {
      hits.set(k, list);
      return true;
    }

    list.push(now);
    hits.set(k, list);

    while (hits.size > maxEntries) {
      const oldest = hits.keys().next().value;
      if (oldest === undefined) break;
      hits.delete(oldest);
    }

    return false;
  };
}
