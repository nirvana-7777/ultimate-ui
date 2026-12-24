import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EPGService } from '@/services/epgService';
import { useProviders } from '@/hooks/useProviders';
import { useProviderChannels } from '@/hooks/useProviderChannels';
import { useEpgSelection } from '@/hooks/useEpgSelection';
import { usePlayback } from '@/hooks/usePlayback';
import { useSwipeNavigation } from '@/hooks/useSwipeNavigation';
import { ProviderColumn } from '@/components/epg/ProviderColumn';
import { ChannelColumn } from '@/components/epg/ChannelColumn';
import { TimelineColumn } from '@/components/epg/TimelineColumn';
import { FloatingPlayer } from '@/components/epg/FloatingPlayer';
import { useProviderTimers } from '@/hooks/useProviderTimers';
import { recordingBackend } from '@/services/recordingsService';
import { useToast } from '@/lib/toast';
import { findTimerForProgram } from '@/lib/recordings';
import { TimerDialog } from '@/components/recordings/TimerDialog';
import { getConfig } from '@/lib/api';
import { localDateKey } from '@/lib/time';
import type { Channel, Program } from '@/lib/types';

/**
 * EPG browser: Provider → Channels → Programme.
 * Selection is kept in the URL; on narrow screens the three columns turn into
 * a drill-down (one column at a time, `data-stage` drives the CSS).
 */
export function EPGPage() {
  const cfg = getConfig();
  const service = useMemo(
    () =>
      new EPGService({
        timezone: cfg.ui.timezone,
        catchupMaxHours: cfg.catchup.max_hours,
        // Playback (live and catchup) falls back to the backend URL when no
        // separate public URL is set.
        ultimateBackendPublicUrl: cfg.ultimate_backend.public_url || cfg.ultimate_backend.url,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  // Same fallback as above: catchup Play is offered whenever the browser has a
  // backend URL to try (public_url, else the normal url).
  const publicUrlConfigured = !!(cfg.ultimate_backend.public_url || cfg.ultimate_backend.url);

  const { provider, channel: channelParam, selectProvider, selectChannel } = useEpgSelection();
  const providers = useProviders(service);
  const channels = useProviderChannels(service, provider);
  const playback = usePlayback(service);

  const { showToast } = useToast();
  const { timers, remove: removeLocalTimer, reload: reloadTimers } = useProviderTimers(provider);
  const [timerBusy, setTimerBusy] = useState(false);
  const [recordTarget, setRecordTarget] = useState<{ channel: Channel; program: Program } | null>(null);
  const editTimer = useMemo(
    () => (recordTarget ? findTimerForProgram(timers, recordTarget.program) ?? null : null),
    [timers, recordTarget]
  );
  const hasTimer = useCallback((p: Program) => !!findTimerForProgram(timers, p), [timers]);

  const deleteTimer = useCallback(
    async (_c: Channel, p: Program) => {
      const t = findTimerForProgram(timers, p);
      if (!t || timerBusy) return;
      const ask =
        t.state === 'RECORDING'
          ? `Laufende Aufnahme „${p.title}“ abbrechen und Timer löschen?`
          : `Timer für „${p.title}“ löschen?`;
      if (!window.confirm(ask)) return;
      setTimerBusy(true);
      try {
        await recordingBackend(t.source).deleteTimer(t, t.state === 'RECORDING');
        // Switch back to "Aufnehmen" immediately; a reload could still list the timer for a moment.
        removeLocalTimer(t.key);
        showToast(`Timer für „${p.title}“ gelöscht`, 'success');
      } catch (e) {
        showToast(`Timer konnte nicht gelöscht werden: ${(e as Error).message}`, 'error');
      } finally {
        setTimerBusy(false);
      }
    },
    [timers, timerBusy, showToast, removeLocalTimer]
  );
  const [anchor, setAnchor] = useState(() => new Date());
  const [refreshNonce, setRefreshNonce] = useState(0);

  const channel = useMemo(
    () => channels.channels.find((c) => String(c.id) === channelParam) ?? null,
    [channels.channels, channelParam]
  );
  const providerLabel = useMemo(
    () => providers.providers.find((p) => p.key === provider)?.label ?? provider,
    [providers.providers, provider]
  );

  // Header "refresh" button.
  useEffect(() => {
    const handler = () => {
      service.cache.clearVolatile();
      providers.reload();
      channels.reload();
      setRefreshNonce((n) => n + 1);
    };
    window.addEventListener('ultimate:refresh', handler);
    return () => window.removeEventListener('ultimate:refresh', handler);
  }, [service, providers.reload, channels.reload]);

  const handleSelectProvider = useCallback(
    (key: string) => {
      if (key !== provider) selectProvider(key);
    },
    [provider, selectProvider]
  );

  const handleSelectChannel = useCallback(
    (c: Channel) => {
      setAnchor(new Date());
      selectChannel(String(c.id));
    },
    [selectChannel]
  );

  const stage: 'providers' | 'channels' | 'timeline' = channel
    ? 'timeline'
    : provider
      ? 'channels'
      : 'providers';

  // Direction of the last level change; drives the slide-in animation (narrow screens).
  const STAGE_ORDER = { providers: 0, channels: 1, timeline: 2 } as const;
  const prevStage = useRef(stage);
  const direction = useRef<'forward' | 'back'>('forward');
  if (prevStage.current !== stage) {
    direction.current = STAGE_ORDER[stage] > STAGE_ORDER[prevStage.current] ? 'forward' : 'back';
    prevStage.current = stage;
  }

  // Remember where we came from so a swipe left can go "forward" again after going back.
  const lastSelection = useRef<{ provider: string | null; channel: string | null }>({
    provider: null,
    channel: null,
  });
  useEffect(() => {
    if (!provider) return;
    if (lastSelection.current.provider !== provider) {
      lastSelection.current = { provider, channel: null };
    }
    if (channelParam) lastSelection.current.channel = channelParam;
  }, [provider, channelParam]);

  const browserRef = useRef<HTMLDivElement>(null);
  useSwipeNavigation(browserRef, {
    onBack: () => {
      if (channel) selectChannel(null);
      else if (provider) selectProvider(null);
    },
    onForward: () => {
      const last = lastSelection.current;
      if (!provider) {
        if (last.provider) selectProvider(last.provider);
      } else if (!channel) {
        const target = channels.channels.find((c) => String(c.id) === last.channel);
        if (target) handleSelectChannel(target);
      }
    },
  });

  return (
    <div className="epg-browser" data-stage={stage} data-dir={direction.current} ref={browserRef}>
      <ProviderColumn
        providers={providers.providers}
        loading={providers.loading}
        selected={provider}
        onSelect={handleSelectProvider}
      />
      <ChannelColumn
        key={provider ?? 'none'}
        service={service}
        providerLabel={providerLabel}
        channels={channels.channels}
        loading={channels.loading}
        error={channels.error}
        selectedId={channelParam}
        onSelect={handleSelectChannel}
        onPlayLive={playback.playChannel}
        onRetry={channels.reload}
        onBack={() => selectProvider(null)}
      />
      <TimelineColumn
        key={`${provider}|${channel?.id ?? 'none'}|${localDateKey(anchor)}|${refreshNonce}`}
        service={service}
        channel={channel}
        anchor={anchor}
        timezone={cfg.ui.timezone}
        publicUrlConfigured={publicUrlConfigured}
        onJump={setAnchor}
        onBack={() => selectChannel(null)}
        onPlay={playback.playProgram}
        onCatchup={playback.playCatchup}
        onDownload={playback.download}
        onVod={playback.playVodLink}
        onRecord={(c, p) => setRecordTarget({ channel: c, program: p })}
        onUpdateTimer={(c, p) => setRecordTarget({ channel: c, program: p })}
        onDeleteTimer={deleteTimer}
        hasTimer={hasTimer}
        timerBusy={timerBusy}
      />
      <FloatingPlayer state={playback.player} onClose={playback.closePlayer} />
      <TimerDialog
        channel={recordTarget?.channel ?? null}
        program={recordTarget?.program ?? null}
        timer={editTimer}
        onSaved={reloadTimers}
        timezone={cfg.ui.timezone}
        onClose={() => setRecordTarget(null)}
      />
    </div>
  );
}
