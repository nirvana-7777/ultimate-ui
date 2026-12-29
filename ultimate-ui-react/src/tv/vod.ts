import { api } from '@/lib/api';
import { isPaidRaw } from '@/lib/pricing';
import { parseVodMeta, type VodMeta } from '@/lib/vodMeta';
import { resolveManifest } from '@/services/manifestService';
import type { PlaybackTarget } from '@/services/recordingsService';

/**
 * VOD on the TV: the tree of the Ultimate Backend is walked directly
 * (GET /api/providers/<p>/vod and .../vod/<content_id>), the same way the Kodi addon does it.
 * The backend answers a mix of categories (type "vod_category") and playable items (type "vod").
 */

// ------------------------------------------------------------------ model

/** A provider as the first level of the tree. */
export interface VodProviderNode {
  kind: 'provider';
  key: string;
  provider: string;
  name: string;
  logo?: string;
  /** Search results: opening the provider shows its hits for this text. */
  search?: string;
}

/** A browsable node: category, collection, series, season ... */
export interface VodCategoryNode {
  kind: 'category';
  key: string;
  provider: string;
  id: string;
  name: string;
  logo?: string;
  description?: string;
  childCount?: number;
  clearlogo?: string;
}

/** A playable leaf: movie, episode, documentary ... */
export interface VodVideo {
  kind: 'item';
  key: string;
  provider: string;
  id: string;
  name: string;
  logo?: string;
  description?: string;
  durationSeconds?: number;
  year?: number;
  rating?: string;
  genres: string[];
  cast: string[];
  director?: string;
  season?: number;
  episode?: number;
  seriesTitle?: string;
  /** The provider's id of the series this episode belongs to (not always a node of the tree). */
  seriesId?: string;
  /** Costs extra (rental, purchase, pay-per-view). */
  paid: boolean;
  free: boolean;
  /** All further attributes of the backend (people with portraits, languages, availability ...). */
  meta: VodMeta;
}

export type VodNode = VodProviderNode | VodCategoryNode | VodVideo;

export interface VodPageResult {
  entries: VodNode[];
  nextCursor: string | null;
  total: number | null;
}

/** Where the children of a node live. null = nothing below it (a video). */
export interface NodeRef {
  provider: string;
  /** '' = the provider's root. */
  contentId: string;
  /** Set: the node is the provider's search result for this text, not a folder of the tree. */
  search?: string;
}

export function childRef(node: VodNode | undefined): NodeRef | null {
  if (!node) return null;
  if (node.kind === 'provider') return { provider: node.provider, contentId: '', search: node.search };
  if (node.kind === 'category') return { provider: node.provider, contentId: node.id };
  return null;
}

export const refKey = (r: NodeRef) => `${r.provider}\u0000${r.contentId}\u0000${r.search ?? ''}`;

// ------------------------------------------------------------ normalising

const pick = (o: any, ...keys: string[]) => {
  for (const k of keys) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
};
const str = (v: unknown): string | undefined => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s || undefined;
};
const num = (v: unknown): number | undefined => {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) || n === 0 ? undefined : n;
};
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => str(typeof x === 'object' ? (x as any)?.name : x)).filter((x): x is string => !!x) : [];

/** The backend mixes casings: categories are snake_case, items carry PascalCase fields plus snake_case ones. */
export function normalizeNode(raw: any, provider: string): VodNode | null {
  const id = str(pick(raw, 'id', 'Id'));
  if (!id) return null;
  const name = str(pick(raw, 'name', 'Name')) ?? id;
  const type = str(raw?.type) ?? 'vod';

  if (type === 'vod_category') {
    // Remember the artwork by id and by name: episodes often know their series only by its title.
    const art = { clearlogo: str(raw.images?.clearlogo), poster: str(raw.images?.poster) };
    if (art.clearlogo || art.poster) {
      seriesArt.set(`${provider}/${id}`, art);
      seriesArt.set(`${provider}/series/${name}`, art);
    }
    return {
      kind: 'category',
      key: `c:${id}`,
      provider,
      id,
      name,
      logo: str(pick(raw, 'logo_url', 'LogoUrl')),
      description: str(pick(raw, 'description', 'Description')),
      childCount: num(raw.child_count),
      clearlogo: str(raw.images?.clearlogo),
    };
  }

  const genres = list(raw.genres);
  const genre = str(pick(raw, 'genre', 'Genre'));
  if (!genres.length && genre) genres.push(genre);
  const duration = num(raw.duration_seconds) ?? (num(raw.duration_minutes) ? num(raw.duration_minutes)! * 60 : undefined);

  // Series artwork counts for every episode: take what the entry lacks from its series.
  const meta = parseVodMeta(raw);
  const seriesTitle = str(raw.series_title);
  const seriesId = str(raw.series_id);
  const keys = [seriesId && `${provider}/${seriesId}`, seriesTitle && `${provider}/series/${seriesTitle}`].filter((k): k is string => !!k);
  const lent = keys.map((k) => seriesArt.get(k)).find(Boolean);
  const clearlogo = meta.art.clearlogo ?? lent?.clearlogo;
  // An episode that brings its own logo shares it with its siblings.
  if (meta.art.clearlogo) keys.forEach((k) => seriesArt.set(k, { ...seriesArt.get(k), clearlogo }));
  meta.art = { ...meta.art, clearlogo, poster: meta.art.poster ?? lent?.poster };

  return {
    kind: 'item',
    key: `v:${id}`,
    provider,
    id,
    name,
    logo: str(pick(raw, 'LogoUrl', 'logo_url', 'poster_url', 'thumbnail_url')),
    // Description is short, long_description is the full text; the longer one wins.
    description: [str(pick(raw, 'long_description')), str(pick(raw, 'description', 'Description'))]
      .filter((x): x is string => !!x)
      .sort((a, b) => b.length - a.length)[0],
    durationSeconds: duration,
    year: num(raw.release_year),
    rating: str(raw.rating),
    genres,
    cast: list(raw.cast),
    director: str(raw.director),
    season: num(raw.season_number),
    episode: num(raw.episode_number),
    seriesTitle: str(raw.series_title),
    seriesId: str(raw.series_id),
    paid: isPaidRaw(raw),
    free: raw.IsFree === true,
    meta,
  };
}

/** Clearlogo and poster of series seen while browsing, lent to their episodes. */
const seriesArt = new Map<string, { clearlogo?: string; poster?: string }>();

// ---------------------------------------------------------------- ordering

/** "Staffel 2", "Season 2", "Saison 2" ... -> 2. Names without a number (Specials, Extras) -> undefined. */
export function seasonNumber(name: string): number | undefined {
  const m = name.match(/\b(?:staffel|season|saison|temporada|stagione|sezon|serie)\s*\.?\s*0*(\d{1,3})\b/i) ?? name.match(/^s\s*0*(\d{1,3})$/i);
  return m ? Number(m[1]) : undefined;
}

/**
 * The backend does not guarantee an order: "Staffel 2" may come before "Staffel 1". Season folders
 * are sorted by their number (ascending), episodes newest first: highest season/episode on top. Everything else keeps its place: the
 * sorted entries only move between the slots the entries of their own kind already occupy.
 */
export function sortVodEntries(entries: VodNode[]): VodNode[] {
  const out = entries.slice();

  const reorder = (slots: number[], cmp: (a: VodNode, b: VodNode) => number) => {
    if (slots.length < 2) return;
    const sorted = slots.map((i) => out[i]).sort(cmp); // stable
    slots.forEach((slot, k) => {
      out[slot] = sorted[k];
    });
  };

  const seasonSlots: number[] = [];
  const episodeSlots: number[] = [];
  out.forEach((n, i) => {
    if (n.kind === 'category' && seasonNumber(n.name) !== undefined) seasonSlots.push(i);
    else if (n.kind === 'item' && n.episode !== undefined) episodeSlots.push(i);
  });

  reorder(seasonSlots, (a, b) => seasonNumber((a as VodCategoryNode).name)! - seasonNumber((b as VodCategoryNode).name)!);
  reorder(episodeSlots, (a, b) => {
    const x = a as VodVideo;
    const y = b as VodVideo;
    return (y.season ?? 0) - (x.season ?? 0) || (y.episode ?? 0) - (x.episode ?? 0);
  });
  return out;
}

// ------------------------------------------------------------------ loading

const PAGE_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 25_000;
/** How long a search waits for one provider. The others are shown as they answer. */
export const SEARCH_TIMEOUT_MS = 20_000;

const seg = encodeURIComponent;

/** Like the Kodi addon: no leading slash, slashes inside the id stay path separators. */
function nodePath(provider: string, contentId: string): string {
  const id = contentId.replace(/^\/+/, '');
  const base = `/api/vod-tree/${seg(provider)}`;
  return id ? `${base}/${id.split('/').map(seg).join('/')}` : base;
}

const pages = new Map<string, { at: number; page: VodPageResult }>();
const inflight = new Map<string, Promise<VodPageResult>>();

/** Paid items are hidden unless the viewer switched them on (Settings). Default: hidden. */
let showPaid = false;

/** Changing it drops the cached pages, they were filtered with the old value. */
export function setVodShowPaid(on: boolean): void {
  if (on === showPaid) return;
  showPaid = on;
  pages.clear();
}

/** A page that is hidden completely makes the panel stall (nothing to select, so nothing triggers the next page). */
const MAX_SKIPPED_PAGES = 6;

async function requestPage(ref: NodeRef, cursor: string | null): Promise<any> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), ref.search ? SEARCH_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  try {
    const params = new URLSearchParams();
    if (ref.search) params.set('q', ref.search);
    if (cursor) params.set('cursor', cursor);
    const path = ref.search ? `/api/search/${seg(ref.provider)}` : nodePath(ref.provider, ref.contentId);
    const q = params.toString() ? `?${params}` : '';
    return await api.get<any>(`${path}${q}`, { signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted) throw new Error('Zeitüberschreitung beim Laden');
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchPage(ref: NodeRef, cursor: string | null): Promise<VodPageResult> {
  const seen = new Set<string>();
  const entries: VodNode[] = [];
  let next = cursor;
  let nextCursor: string | null = null;
  let total: number | null = null;

  for (let hop = 0; hop <= MAX_SKIPPED_PAGES; hop++) {
    const data = await requestPage(ref, next);
    const raw: any[] = Array.isArray(data?.entries) ? data.entries : [];
    for (const r of raw) {
      const n = normalizeNode(r, ref.provider);
      if (!n || seen.has(n.key)) continue;
      seen.add(n.key);
      if (!showPaid && n.kind === 'item' && n.paid) continue;
      entries.push(n);
    }
    nextCursor = str(data?.next_cursor) ?? null;
    total = num(data?.total) ?? total;
    // Something to show, or nothing more to load: done. Otherwise the whole page was paid content.
    if (entries.length > 0 || !nextCursor) break;
    next = nextCursor;
  }
  // The backend total still counts the hidden items, so it is not shown while they are filtered.
  // Search hits keep the provider's ranking.
  return { entries: ref.search ? entries : sortVodEntries(entries), nextCursor, total: showPaid ? total : null };
}

/**
 * One page of a node. The first page is kept for ten minutes (browsing back and forth, previews and
 * the provider probe share it); later pages always go to the server. Concurrent calls share one request.
 */
export function loadVodPage(ref: NodeRef, cursor: string | null = null): Promise<VodPageResult> {
  const key = `${refKey(ref)}\u0001${cursor ?? ''}`;
  if (!cursor) {
    const hit = pages.get(key);
    if (hit && Date.now() - hit.at < PAGE_TTL_MS) return Promise.resolve(hit.page);
  }
  const running = inflight.get(key);
  if (running) return running;
  const p = fetchPage(ref, cursor)
    .then((page) => {
      if (!cursor) pages.set(key, { at: Date.now(), page });
      return page;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** The cached first page, if it is still fresh (lets the panel paint without a spinner). */
export function cachedVodPage(ref: NodeRef): VodPageResult | null {
  const hit = pages.get(`${refKey(ref)}\u0001`);
  return hit && Date.now() - hit.at < PAGE_TTL_MS ? hit.page : null;
}

/**
 * Some providers (RTL+) wrap a movie in a folder of its own. Such a folder behaves like the movie:
 * this looks inside and remembers the answer. Seasons and series are never unwrapped.
 */
const singles = new Map<string, VodVideo | null>();
export const singleOf = (node: VodCategoryNode): VodVideo | null => singles.get(`${node.provider}/${node.key}`) ?? null;

export async function peekSingle(node: VodCategoryNode): Promise<VodVideo | null> {
  const ref = childRef(node);
  if (!ref || (node.childCount ?? 1) > 1) return null;
  const page = await loadVodPage(ref);
  const only = page.entries.length === 1 && !page.nextCursor ? page.entries[0] : undefined;
  const movie = only?.kind === 'item' && !only.seriesTitle && !episodeTag(only) ? only : null;
  // The folder's own picture is the movie poster; lend it if the movie brings none.
  if (movie?.meta && !movie.meta.art.poster && node.logo) {
    movie.meta = { ...movie.meta, art: { ...movie.meta.art, poster: node.logo } };
  }
  singles.set(`${node.provider}/${node.key}`, movie);
  return movie;
}

/** Every entry of a node: all pages, newest data first from the cache. A node that never ends stops after maxPages. */
export async function loadAllEntries(ref: NodeRef, maxPages = 25): Promise<VodNode[]> {
  const out: VodNode[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const r: VodPageResult = await loadVodPage(ref, cursor);
    for (const n of r.entries) {
      if (!seen.has(n.key)) {
        seen.add(n.key);
        out.push(n);
      }
    }
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return sortVodEntries(out);
}

/** One playable entry by id (the backend answers a single entry for a video). */
export async function fetchVideo(provider: string, id: string): Promise<VodVideo | null> {
  const data = await api.get<any>(nodePath(provider, id));
  const entries: any[] = Array.isArray(data?.entries) ? data.entries : [];
  for (const raw of entries) {
    const n = normalizeNode(raw, provider);
    if (n?.kind === 'item') return n;
  }
  return null;
}

// ------------------------------------------------------------- playback

export async function resolveVodPlayback(item: VodVideo): Promise<PlaybackTarget> {
  const { url, drm } = await resolveManifest('vod', item.provider, item.id);
  if (!url) throw new Error('Kein Stream für dieses Video verfügbar');
  return { url, drm };
}

// ------------------------------------------------------------- display

export const episodeTag = (v: VodVideo): string | undefined =>
  v.season !== undefined && v.episode !== undefined
    ? `S${String(v.season).padStart(2, '0')}E${String(v.episode).padStart(2, '0')}`
    : v.episode !== undefined
      ? `Folge ${v.episode}`
      : undefined;

/** 1 Std 25 Min, like the programme labels. */
export function durationLabel(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} Min`;
  return m % 60 === 0 ? `${m / 60} Std` : `${Math.floor(m / 60)} Std ${m % 60} Min`;
}
