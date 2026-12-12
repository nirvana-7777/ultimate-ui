import { useCallback, useEffect, useState } from 'react';
import { cloudRecordings, localRecordings, localRecordingsEnabled } from '@/services/recordingsService';
import type { TimerItem } from '@/lib/recordings';

/**
 * Active timers of one provider, so the EPG can tell which programmes already
 * have a timer: the provider's cloud timers and, when configured, the local ones.
 * Failures (provider without recording support) just mean "no timers".
 */
export function useProviderTimers(provider: string | null) {
  const [timers, setTimers] = useState<TimerItem[]>([]);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    setTimers([]);
    if (!provider) return;
    const c = new AbortController();
    // Cloud timers of the provider plus the local ones (ultimate-recording) when it is configured.
    const sources = [cloudRecordings.timers(provider, false, { signal: c.signal }).catch(() => [] as TimerItem[])];
    if (localRecordingsEnabled()) {
      sources.push(localRecordings.timers(provider, false, { signal: c.signal }).catch(() => [] as TimerItem[]));
    }
    Promise.all(sources).then((lists) => {
      if (!c.signal.aborted) setTimers(lists.flat());
    });
    return () => c.abort();
  }, [provider, nonce]);

  /** Drops a deleted timer right away so the UI does not wait for the next reload. */
  const remove = useCallback(
    (key: string) => setTimers((prev) => prev.filter((t) => t.key !== key)),
    []
  );

  return { timers, remove, reload: useCallback(() => setNonce((n) => n + 1), []) };
}
