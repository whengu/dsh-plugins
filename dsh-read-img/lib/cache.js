/**
 * Bounded LRU cache. Insertion order doubles as recency: a hit is re-inserted
 * at the tail, and the head is evicted once the limit is exceeded.
 *
 * Entries may carry an expiry (`ttlMs` on `set`): an expired entry reads as
 * absent and is dropped on access. Content-addressed file entries need no
 * expiry — their key changes with their bytes — but URL entries do, because
 * the same URL can serve different bytes over time.
 */
export class LruCache {
  /** @param {number} limit - maximum number of retained entries. */
  constructor(limit) {
    if (!Number.isInteger(limit) || limit <= 0) throw new Error(`LruCache: invalid limit ${limit}`);
    /** @type {number} */
    this.limit = limit;
    /** @type {Map<string, { value: unknown, expiresAt: number | null }>} */
    this.map = new Map();
  }

  /** @param {string} key */
  get(key) {
    const entry = this.map.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /**
   * @param {string} key
   * @param {unknown} value
   * @param {number} [ttlMs] - when set, the entry expires this many ms from now.
   */
  set(key, value, ttlMs) {
    const expiresAt = ttlMs === undefined ? null : Date.now() + ttlMs;
    this.map.delete(key);
    this.map.set(key, { value, expiresAt });
    while (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }

  get size() {
    return this.map.size;
  }

  clear() {
    this.map.clear();
  }
}
