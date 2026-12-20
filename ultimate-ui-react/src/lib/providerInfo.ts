import { useEffect, useState } from 'react';
import { loadRecordingProviders, type RecordingProvider } from '@/services/recordingsService';

export type ProviderInfo = RecordingProvider;

/** One request for the whole app: the pages share the provider list (names and logos). */
let known: ProviderInfo[] | null = null;
let inflight: Promise<ProviderInfo[]> | null = null;
const listeners = new Set<(p: ProviderInfo[]) => void>();

function load(force = false): Promise<ProviderInfo[]> {
  if (known && !force) return Promise.resolve(known);
  if (!inflight) {
    inflight = loadRecordingProviders()
      .then((list) => {
        // A failed request returns an empty list: keep what is already known.
        if (list.length > 0 || !known) known = list;
        listeners.forEach((l) => l(known!));
        return known!;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/**
 * Name and logo of a provider by its key. Until the list is loaded (or if the provider is
 * unknown) the key itself stands in as the name, so nothing is ever blank.
 */
export function useProviderInfo(): (key: string) => ProviderInfo {
  const [list, setList] = useState<ProviderInfo[]>(known ?? []);
  useEffect(() => {
    let alive = true;
    const on = (p: ProviderInfo[]) => alive && setList(p);
    listeners.add(on);
    void load().then(on);
    const refresh = () => void load(true);
    window.addEventListener('ultimate:refresh', refresh);
    return () => {
      alive = false;
      listeners.delete(on);
      window.removeEventListener('ultimate:refresh', refresh);
    };
  }, []);
  return (key: string) => list.find((p) => p.key === key) ?? { key, label: key };
}
