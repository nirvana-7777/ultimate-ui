import { useEffect, useState } from 'react';

/**
 * Persistent image cache (Cache Storage) for channel logos.
 *
 * - Hit: shown from the device at once, no request. An entry older than REFRESH_MS is
 *   re-downloaded silently in the background and replaces the stored one (the next start shows it).
 * - Miss: downloaded, stored and shown.
 * - Hosts that do not allow CORS cannot be read into the cache; for those the plain URL is used
 *   (the WebView's own HTTP cache still applies) and CORS is not retried for a while.
 */

const CACHE_NAME = 'ultimate-logos-v1';
const REFRESH_MS = 7 * 24 * 3_600_000;
const MAX_ENTRIES = 2000;
const NO_CORS_RETRY_MS = 10 * 60_000;
const STAMP = 'x-cached-at';

const blobUrls = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
const noCors = new Map<string, number>();

const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

const supported = () => typeof caches !== 'undefined' && typeof fetch !== 'undefined';

async function download(cache: Cache, url: string): Promise<Blob | null> {
  const origin = originOf(url);
  const blockedAt = noCors.get(origin);
  if (blockedAt && Date.now() - blockedAt < NO_CORS_RETRY_MS) return null;
  try {
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.size) return null;
    const headers = new Headers({ 'content-type': blob.type || 'image/png', [STAMP]: String(Date.now()) });
    await cache.put(url, new Response(blob, { headers }));
    return blob;
  } catch {
    noCors.set(origin, Date.now());
    return null;
  }
}

async function trim(cache: Cache): Promise<void> {
  const keys = await cache.keys();
  // keys() is in insertion order: the oldest entries go first.
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) await cache.delete(k);
}

async function resolve(url: string): Promise<string | null> {
  if (!supported()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(url);
    if (hit) {
      const blob = await hit.blob();
      const age = Date.now() - Number(hit.headers.get(STAMP) ?? 0);
      if (age > REFRESH_MS) void download(cache, url); // silent update, shown next time
      const objectUrl = URL.createObjectURL(blob);
      blobUrls.set(url, objectUrl);
      return objectUrl;
    }
    const blob = await download(cache, url);
    if (!blob) return null;
    void trim(cache);
    const objectUrl = URL.createObjectURL(blob);
    blobUrls.set(url, objectUrl);
    return objectUrl;
  } catch {
    return null;
  }
}

/** Object URL of the cached image, or null when it cannot be cached (use the original URL then). */
export function cachedImageUrl(url: string): Promise<string | null> {
  const known = blobUrls.get(url);
  if (known) return Promise.resolve(known);
  let p = inflight.get(url);
  if (!p) {
    p = resolve(url).finally(() => inflight.delete(url));
    inflight.set(url, p);
  }
  return p;
}

/**
 * `undefined` while the cache is being asked (a few ms), then the cached object URL or the
 * original URL. Pass undefined to switch the cache off for this call.
 */
export function useCachedImage(url: string | undefined): string | undefined {
  const [src, setSrc] = useState<string | undefined>(() => (url ? blobUrls.get(url) : undefined));
  useEffect(() => {
    if (!url) {
      setSrc(undefined);
      return;
    }
    let alive = true;
    const known = blobUrls.get(url);
    if (known) setSrc(known);
    else {
      setSrc(undefined);
      cachedImageUrl(url).then((u) => alive && setSrc(u ?? url));
    }
    return () => {
      alive = false;
    };
  }, [url]);
  return src;
}

/** Makes sure one image is stored (no object URL is created); old entries are refreshed silently. */
async function warm(url: string): Promise<void> {
  if (blobUrls.has(url)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(url);
    if (!hit) {
      if (await download(cache, url)) void trim(cache);
    } else if (Date.now() - Number(hit.headers.get(STAMP) ?? 0) > REFRESH_MS) {
      await download(cache, url);
    }
  } catch {
    /* no cache: nothing to warm */
  }
}

/** Fills the cache in the background (a few at a time) so logos are ready before they are needed. */
export function prefetchImages(urls: (string | undefined)[], concurrency = 4): void {
  if (!supported()) return;
  const queue = [...new Set(urls.filter((u): u is string => !!u && /^https?:\/\//i.test(u)))];
  const worker = async () => {
    for (let u = queue.shift(); u; u = queue.shift()) await warm(u);
  };
  for (let i = 0; i < concurrency; i++) void worker();
}
