/**
 * VOD search, shared by the web page and the TV. Every provider is asked on its own, so fast
 * ones show up at once and a slow or broken one delays nobody. The state lives outside React:
 * it survives leaving the page, playing a video and coming back.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { api, ApiError } from '@/lib/api';
import { createLimiter } from '@/lib/limiter';
import { loadVodPage, type VodNode } from '@/tv/vod';

export interface SearchHits {
  provider: string;
  status: 'pending' | 'done' | 'error';
  entries: VodNode[];
  nextCursor: string | null;
  error?: string;
}

export interface SearchState {
  query: string;
  /** '' = all providers. */
  scope: string;
  /** In the order the providers answered (pending ones last), so rows above a selection stay put. */
  results: SearchHits[];
}

const EMPTY: SearchState = { query: '', scope: '', results: [] };
/** Browsers open about six connections per server: leave some for the rest of the app. */
const PARALLEL = 4;

let state = EMPTY;
let generation = 0;
const listeners = new Set<() => void>();
const limit = createLimiter(PARALLEL);

function set(next: SearchState) {
  state = next;
  listeners.forEach((l) => l());
}

function settle(gen: number, hits: SearchHits) {
  if (gen !== generation) return; // an answer for an older search
  const others = state.results.filter((r) => r.provider !== hits.provider);
  const done = others.filter((r) => r.status !== 'pending');
  const pending = others.filter((r) => r.status === 'pending');
  set({ ...state, results: [...done, hits, ...pending] });
}

async function ask(gen: number, provider: string, query: string): Promise<void> {
  const none = { provider, entries: [], nextCursor: null };
  try {
    // A search that was replaced while waiting in the queue is not sent at all.
    if (gen !== generation) return;
    const page = await loadVodPage({ provider, contentId: '', search: query });
    settle(gen, { provider, status: 'done', entries: page.entries, nextCursor: page.nextCursor });
  } catch (e) {
    // 404: a provider without VOD.
    if (e instanceof ApiError && e.status === 404) settle(gen, { ...none, status: 'done' });
    else settle(gen, { ...none, status: 'error', error: (e as Error).message || 'Fehler' });
  }
}

export function startSearch(query: string, providers: string[], scope = ''): void {
  const q = query.trim();
  const gen = ++generation;
  const targets = !q ? [] : scope ? [scope] : providers;
  set({ query: q, scope, results: targets.map((provider) => ({ provider, status: 'pending', entries: [], nextCursor: null })) });
  targets.forEach((p) => void limit(() => ask(gen, p, q)));
}

/** Next page of one provider. */
export async function loadMoreHits(provider: string): Promise<void> {
  const gen = generation;
  const hits = state.results.find((r) => r.provider === provider);
  if (!hits?.nextCursor || hits.status !== 'done') return;
  const replace = (next: SearchHits) => {
    if (gen === generation) set({ ...state, results: state.results.map((r) => (r.provider === provider ? next : r)) });
  };
  try {
    const page = await loadVodPage({ provider, contentId: '', search: state.query }, hits.nextCursor);
    const known = new Set(hits.entries.map((e) => e.key));
    replace({ ...hits, entries: [...hits.entries, ...page.entries.filter((e) => !known.has(e.key))], nextCursor: page.nextCursor });
  } catch (e) {
    replace({ ...hits, error: (e as Error).message });
  }
}

export function clearSearch(): void {
  generation += 1;
  set(EMPTY);
}

export function useSearch(): SearchState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state
  );
}

/** Providers the backend marks as unable to search. An older backend sends no flag: all are asked. */
async function loadWithoutSearch(): Promise<Set<string>> {
  try {
    const data = await api.get<any>('/api/mapping/providers');
    const all: any[] = data?.providers?.all_providers ?? [];
    return new Set(all.filter((p) => p?.capabilities?.search === false).map((p) => String(p.name)));
  } catch {
    return new Set();
  }
}

/** The providers that can search; null until that is known. */
export function useSearchProviders(keys: string[]): string[] | null {
  const [without, setWithout] = useState<Set<string> | null>(null);
  useEffect(() => {
    let alive = true;
    void loadWithoutSearch().then((s) => alive && setWithout(s));
    return () => {
      alive = false;
    };
  }, []);
  return useMemo(() => (without ? keys.filter((k) => !without.has(k)) : null), [keys, without]);
}
