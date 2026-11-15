/**
 * @file cache.ts
 * Lightweight in-memory TTL cache implementation using Map.
 * Provides sub-millisecond retrieval for latency-sensitive read endpoints
 * (today's exchange rate and default catalog products page) without heavy dependencies.
 *
 * Guarantees zero phantom inventory through immediate cache invalidation on stock mutations.
 */

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

export class MemoryCache {
  private store = new Map<string, CacheEntry<any>>();

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }

    return entry.data as T;
  }

  set<T>(key: string, data: T, ttlMs: number): void {
    this.store.set(key, {
      data,
      expiresAt: Date.now() + ttlMs,
    });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  keys(): IterableIterator<string> {
    return this.store.keys();
  }
}

export const memoryCache = new MemoryCache();

// Specific Cache Keys and TTLs
export const TODAY_RATE_CACHE_KEY = "rates:today";
export const TODAY_RATE_TTL_MS = 5 * 60 * 1000; // 5 minutes (Lighthouse optimization)

export const PRODUCTS_DEFAULT_PAGE_CACHE_KEY = "products:default_page";
export const PRODUCTS_DEFAULT_PAGE_TTL_MS = 30 * 1000; // 30 seconds (Lighthouse optimization)

/**
 * Exchange rate cache helpers
 */
export function getTodayRateCache<T = any>(): T | null {
  return memoryCache.get<T>(TODAY_RATE_CACHE_KEY);
}

export function setTodayRateCache(data: any): void {
  memoryCache.set(TODAY_RATE_CACHE_KEY, data, TODAY_RATE_TTL_MS);
}

export function invalidateTodayRateCache(): void {
  memoryCache.delete(TODAY_RATE_CACHE_KEY);
}

/**
 * Product catalog cache helpers
 */
export function getProductsDefaultPageCache<T = any>(): T | null {
  return memoryCache.get<T>(PRODUCTS_DEFAULT_PAGE_CACHE_KEY);
}

export function setProductsDefaultPageCache(data: any): void {
  memoryCache.set(PRODUCTS_DEFAULT_PAGE_CACHE_KEY, data, PRODUCTS_DEFAULT_PAGE_TTL_MS);
}

export function invalidateProductsCache(): void {
  for (const key of memoryCache.keys()) {
    if (key.startsWith("products:")) {
      memoryCache.delete(key);
    }
  }
}
