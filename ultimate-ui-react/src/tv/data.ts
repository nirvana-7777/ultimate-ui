import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { EPGService } from '@/services/epgService';
import type { Program } from '@/lib/types';
import type { DrmInfo } from '@/lib/drm';
import type { RecordingItem } from '@/lib/recordings';
import type { EventItem } from '@/lib/events';
import { resolveEventPlayback } from '@/services/eventsService';
import { episodeTag, resolveVodPlayback, type VodVideo } from './vod';
import { recordingBackend } from '@/services/recordingsService';
import { parseProgramTime } from '@/lib/time';
import { createLimiter } from '@/lib/limiter';
import type { TvBackend } from './backend';
import { prefetchImages } from '@/lib/imageCache';
import { pictureDown, pictureUp, whenPicture } from '@/lib/pictureGate';
import { traceEnd, traceMark, tracePlayer, traceStart } from '@/lib/zapTrace';
import { catalogSignature, readCatalog, writeCatalog } from './catalogCache';
import { isRestartEligible } from '@/lib/catchup';
import { START_AT_WINDOW_START_MS } from '@/lib/timeshift';
import type { AudioQuality, NativePlayRequest, PlayerStatus } from '@/lib/nativePlayer';
import type { TvChannel } from './types';

// ------------------------------------------------------------------ clock

/** Wall clock in ms, refreshed every `intervalMs` (drives progress bars and "now" lines). */
export function useClock(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

// ---------------------------------------------------------------- catalog

export interface TvProvider {
  key: string;
  label: string;
  /** Provider logo (backend field "logo"); optional, not every provider has one. */
  logo?: string;
}

const rawNumber = (ch: TvChannel): number => {
  const r = ch as unknown as Record<string, unknown>;
  const v = Number(r.number ?? r.Number ?? r.channel_number ?? r.ChannelNumber ?? r.lcn ?? r.LCN);
  return Number.isInteger(v) && v > 0 ? v : 0;
};

/** The provider's own numbers if they are complete and unique, otherwise 1..n in list order. */
export function assignNumbers(list: TvChannel[]): TvChannel[] {
  const raw = list.map(rawNumber);
  const usable = raw.every((n) => n > 0) && new Set(raw).size === raw.length;
  return list.map((c, i) => ({ ...c, number: usable ? raw[i] : i + 1 }));
}

/**
 * Providers and all their channels. The list of the last start is shown at once
 * (and registered with the service); the fresh list is loaded in the background and
 * only replaces it when something changed. Without a cache the first start waits.
 */
export function useTvCatalog(service: EPGService) {
  const [state, setState] = useState<{
    loading: boolean;
    error: string | null;
    providers: TvProvider[];
    channels: TvChannel[];
  }>(() => {
    const cached = readCatalog();
    if (!cached) return { loading: true, error: null, providers: [], channels: [] };
    service.primeChannels(cached.channels);
    return { loading: false, error: null, providers: cached.providers, channels: cached.channels };
  });
  const [attempt, setAttempt] = useState(0);
  const signature = useRef(catalogSignature(state.channels, state.providers));
  const startedFromCache = useRef(state.channels.length > 0);

  useEffect(() => {
    let cancelled = false;
    // Only a start without any channels shows the loading screen.
    setState((s) => (s.channels.length === 0 ? { ...s, loading: true, error: null } : s));
    (async () => {
      // With a cached list the last channel starts at once: the refresh must not compete with it.
      if (attempt === 0 && startedFromCache.current) await whenPicture();
      if (cancelled) return;
      const raw = await service.loadProviders();
      const providers: TvProvider[] = raw
        .filter((p: any) => p.enabled !== false)
        .map((p: any) => ({
          key: String(p.name ?? p.id ?? ''),
          label: String(p.label || p.name || `Provider ${p.id}`),
          logo: typeof p.logo === 'string' && p.logo.trim() ? p.logo.trim() : undefined,
        }))
        .filter((p: TvProvider) => p.key);

      const results = await Promise.allSettled(providers.map((p) => service.loadProviderChannels(p.key)));
      if (cancelled) return;

      const channels = assignNumbers(
        results.flatMap((r) =>
          r.status === 'fulfilled'
            ? r.value.map((c) => ({ ...c, uid: `${c.provider ?? ''}|${c.id}`, number: 0 }) as TvChannel)
            : []
        )
      );
      const failed = results.length > 0 && results.every((r) => r.status === 'rejected');

      // A failed refresh keeps what is on screen (offline start, server restarting).
      if (channels.length === 0 || failed) {
        setState((s) =>
          s.channels.length > 0
            ? { ...s, loading: false, error: null }
            : {
                loading: false,
                providers,
                channels: [],
                error: failed ? 'Kanäle konnten nicht geladen werden' : 'Keine Kanäle gefunden. Provider in der Web-Oberfläche einrichten.',
              }
        );
        return;
      }

      // Logos are kept on the device: fetched quietly after start, shown from there next time.
      void whenPicture().then(() => setTimeout(() => prefetchImages(channels.map((c) => c.icon_url)), 3000));
      const sig = catalogSignature(channels, providers);
      writeCatalog({ providers, channels });
      if (sig === signature.current) {
        setState((s) => (s.loading || s.error ? { ...s, loading: false, error: null } : s));
        return;
      }
      signature.current = sig;
      setState({ loading: false, error: null, providers, channels });
    })().catch((e) => {
      if (cancelled) return;
      setState((s) =>
        s.channels.length > 0
          ? { ...s, loading: false, error: null }
          : {
              loading: false,
              providers: [],
              channels: [],
              error: e instanceof Error && e.message ? e.message : 'Kanäle konnten nicht geladen werden',
            }
      );
    });
    return () => {
      cancelled = true;
    };
  }, [service, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}

// ------------------------------------------------------------ preferences

const FAV_KEY = 'ultimate.tv.favorites';
const RECENT_KEY = 'ultimate.tv.recent';
const LAST_KEY = 'ultimate.tv.last';
const SUBTITLES_KEY = 'ultimate.tv.subtitles';
const SHOW_PAID_KEY = 'ultimate.tv.showPaid';
const AUDIO_LANG_KEY = 'ultimate.tv.audioLang';
const AUDIO_QUALITY_KEY = 'ultimate.tv.audioQuality';
const RECENT_MAX = 20;

function readList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeValue(key: string, value: unknown) {
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    /* storage unavailable: preferences just do not persist */
  }
}

/** Favourites, recently watched, the last channel and the settings, kept on the device. */
export function useTvPrefs() {
  const [favorites, setFavorites] = useState(() => readList(FAV_KEY));
  const [recent, setRecent] = useState(() => readList(RECENT_KEY));
  const [lastUid, setLastUid] = useState(() => {
    try {
      return localStorage.getItem(LAST_KEY) || '';
    } catch {
      return '';
    }
  });

  /** Subtitles are off until the viewer switches them on (Settings). */
  const [subtitles, setSubtitlesState] = useState(() => {
    try {
      return localStorage.getItem(SUBTITLES_KEY) === '1';
    } catch {
      return false;
    }
  });

  const setSubtitles = useCallback((on: boolean) => {
    setSubtitlesState(on);
    writeValue(SUBTITLES_KEY, on ? '1' : '0');
  }, []);

  /** Content that costs extra (rental, purchase, pay-per-view) is hidden until the viewer switches it on (Settings). */
  const [showPaid, setShowPaidState] = useState(() => {
    try {
      return localStorage.getItem(SHOW_PAID_KEY) === '1';
    } catch {
      return false;
    }
  });

  const setShowPaid = useCallback((on: boolean) => {
    setShowPaidState(on);
    writeValue(SHOW_PAID_KEY, on ? '1' : '0');
  }, []);

  /** Preferred audio language ('' = automatic) and quality: the player starts every stream with them. */
  const [audioLang, setAudioLangState] = useState(() => {
    try {
      return localStorage.getItem(AUDIO_LANG_KEY) || '';
    } catch {
      return '';
    }
  });
  const [audioQuality, setAudioQualityState] = useState<AudioQuality>(() => {
    try {
      const v = localStorage.getItem(AUDIO_QUALITY_KEY);
      return v === 'stereo' || v === 'ac3' ? v : 'auto';
    } catch {
      return 'auto';
    }
  });

  const setAudioLang = useCallback((code: string) => {
    setAudioLangState(code);
    writeValue(AUDIO_LANG_KEY, code);
  }, []);

  const setAudioQuality = useCallback((quality: AudioQuality) => {
    setAudioQualityState(quality);
    writeValue(AUDIO_QUALITY_KEY, quality);
  }, []);

  const toggleFavorite = useCallback((uid: string): boolean => {
    let added = false;
    setFavorites((cur) => {
      added = !cur.includes(uid);
      const next = added ? [...cur, uid] : cur.filter((x) => x !== uid);
      writeValue(FAV_KEY, next);
      return next;
    });
    return added;
  }, []);

  /** Into the history. Separate from markWatched, so that channels zapped past do not fill it. */
  const addRecent = useCallback((uid: string) => {
    setRecent((cur) => {
      const next = [uid, ...cur.filter((x) => x !== uid)].slice(0, RECENT_MAX);
      writeValue(RECENT_KEY, next);
      return next;
    });
  }, []);

  const markWatched = useCallback((uid: string) => {
    setLastUid((prev) => {
      writeValue(LAST_KEY, uid);
      return prev === uid ? prev : uid;
    });
  }, []);

  return {
    favorites,
    recent,
    lastUid,
    subtitles,
    setSubtitles,
    showPaid,
    setShowPaid,
    audioLang,
    setAudioLang,
    audioQuality,
    setAudioQuality,
    toggleFavorite,
    markWatched,
    addRecent,
  };
}

// -------------------------------------------------------------------- EPG

export interface TimedProgram {
  program: Program;
  start: number;
  end: number;
}

export interface TvEpg {
  /** Time range every channel is loaded for (epoch ms). */
  window: { from: number; to: number };
  /** Starts loading a channel's programmes (once; failures retry after a pause). */
  request(channel: TvChannel): void;
  programs(channel: TvChannel): TimedProgram[] | undefined;
  nowNext(channel: TvChannel, now: number): { now: TimedProgram | null; next: TimedProgram | null };
}

const HALF_HOUR = 30 * 60_000;
const HOUR = 3_600_000;
const WINDOW_BEFORE = 6 * HOUR;
const WINDOW_LENGTH = 36 * HOUR;
const RETRY_AFTER_MS = 30_000;

const computeWindow = () => {
  const from = Math.floor((Date.now() - WINDOW_BEFORE) / HALF_HOUR) * HALF_HOUR;
  return { from, to: from + WINDOW_LENGTH };
};

export function toTimed(programs: Program[]): TimedProgram[] {
  const out: TimedProgram[] = [];
  for (const program of programs) {
    const s = parseProgramTime(program.start_time)?.getTime();
    const e = parseProgramTime(program.end_time)?.getTime();
    if (s === undefined || e === undefined || isNaN(s) || isNaN(e) || e <= s) continue;
    out.push({ program, start: s, end: e });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * One programme window (6 h back, 30 h ahead) per channel, loaded lazily for
 * whatever the interface shows, with bounded concurrency. "Now" and "next"
 * are computed from the clock, not from flags, so they are always current.
 */
export function useTvEpg(service: EPGService): TvEpg {
  const limit = useMemo(() => createLimiter(40), []); // batched, see programBatcher
  const data = useRef(new Map<string, TimedProgram[]>());
  const requested = useRef(new Set<string>());
  const failedAt = useRef(new Map<string, number>());
  const win = useRef(computeWindow());
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const bumpTimer = useRef<number>();

  const scheduleBump = useCallback(() => {
    if (bumpTimer.current) return;
    bumpTimer.current = window.setTimeout(() => {
      bumpTimer.current = undefined;
      bump();
    }, 120);
  }, []);

  // A long-running session: slide the window forward and start over.
  useEffect(() => {
    const t = setInterval(() => {
      if (Date.now() > win.current.from + 12 * HOUR) {
        win.current = computeWindow();
        data.current.clear();
        requested.current.clear();
        failedAt.current.clear();
        bump();
      }
    }, 5 * 60_000);
    return () => clearInterval(t);
  }, []);

  const request = useCallback(
    (channel: TvChannel) => {
      const uid = channel.uid;
      if (requested.current.has(uid)) return;
      const failed = failedAt.current.get(uid);
      if (failed && Date.now() - failed < RETRY_AFTER_MS) return;
      requested.current.add(uid);
      const { from, to } = win.current;
      limit(async () => {
        await whenPicture();
        try {
          const programs = await service.fetchProgramsForChannel(
            channel.id,
            new Date(from),
            new Date(to),
            channel.provider
          );
          if (win.current.from !== from) return; // window moved on meanwhile
          data.current.set(uid, toTimed(programs));
          failedAt.current.delete(uid);
        } catch {
          requested.current.delete(uid);
          failedAt.current.set(uid, Date.now());
        }
        scheduleBump();
      });
    },
    [limit, service, scheduleBump]
  );

  const programs = useCallback((channel: TvChannel) => data.current.get(channel.uid), []);

  const nowNext = useCallback((channel: TvChannel, now: number) => {
    const list = data.current.get(channel.uid);
    if (!list) return { now: null, next: null };
    const i = list.findIndex((p) => p.start <= now && now < p.end);
    if (i >= 0) return { now: list[i], next: list[i + 1] ?? null };
    return { now: null, next: list.find((p) => p.start > now) ?? null };
  }, []);

  const from = win.current.from;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ window: win.current, request, programs, nowNext }), [from, request, programs, nowNext]);
}

// --------------------------------------------------------------- playback

export type PlaybackStatus = 'idle' | 'loading' | 'buffering' | 'playing' | 'ended' | 'error';

export interface PlaybackState {
  channel: TvChannel | null;
  /** Set while a past programme plays from catchup; null = live. */
  catchup: Program | null;
  /** Set while a recording plays; `channel` is then the channel to return to. */
  recording?: RecordingItem | null;
  /** Set while an event plays; `channel` is then the channel to return to. */
  event?: EventItem | null;
  /** Set while a VOD video plays; `channel` is then the channel to return to. */
  vod?: VodVideo | null;
  /** Seconds the provider keeps seekable for this live channel (pause / rewind); 0 or unset = none. */
  timeshiftSeconds?: number;
  /** Set while the channel plays as its timeshift (DVR-window) stream; `channel` is the live channel to return to. */
  timeshift?: boolean;
  status: PlaybackStatus;
  error?: string;
}

/** Resolves a channel (or a catchup programme) to a stream and hands it to the video backend. */
export function useTvPlayback(service: EPGService, backend: TvBackend) {
  const [state, setState] = useState<PlaybackState>({ channel: null, catchup: null, status: 'idle' });
  const stateRef = useRef(state);
  stateRef.current = state;
  const reqId = useRef(0);
  const last = useRef<{ channel: TvChannel; program: Program | null } | { recording: RecordingItem } | { event: EventItem } | { vod: VodVideo } | null>(null);

  useEffect(
    () =>
      backend.onState((e) => {
        const shown = (end: 'frame' | 'error') => {
          pictureUp();
          const line = traceEnd(end);
          if (line) void backend.log(line).catch(() => undefined);
        };
        if (e.state === 'mark') {
          if (e.message) tracePlayer(e.message);
          return;
        }
        if (e.state === 'firstframe') shown('frame');
        else if (e.state === 'error') shown('error');
        // Audio-only channels never render a frame.
        else if (e.state === 'playing') window.setTimeout(pictureUp, 1500);
        setState((s) => {
          if (!s.channel && !s.recording && !s.event && !s.vod) return s;
          switch (e.state) {
            case 'buffering':
              return s.status === 'error' ? s : { ...s, status: 'buffering' };
            case 'playing':
              return { ...s, status: 'playing', error: undefined };
            case 'ended':
              return { ...s, status: 'ended' };
            case 'error':
              return { ...s, status: 'error', error: e.message || 'Wiedergabefehler' };
            default:
              return s;
          }
        });
      }),
    [backend]
  );

  /**
   * Restart: the player must begin at the start of the programme's window. The native start position
   * is applied when the manifest arrives; if the player still ended up at the live edge (it starts
   * dynamic streams there, the web player did the same), seek once from here. Gives up after ~12 s.
   */
  const ensureWindowStart = useCallback(
    async (id: number) => {
      for (let i = 0; i < 24 && id === reqId.current; i++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        let st: PlayerStatus;
        try {
          st = await backend.status();
        } catch {
          return;
        }
        if (!st.playing || st.durationMs <= 0) continue; // not running yet
        // A long window with the playhead at its end: move to the start. (A programme that began a
        // minute ago has a short window, and the end of it is where it should be.)
        if (st.durationMs > 120_000 && st.durationMs - st.positionMs < 60_000) {
          await backend.seekTo(0).catch(() => {});
        }
        return;
      }
    },
    [backend]
  );

  const start = useCallback(
    async (channel: TvChannel, program: Program | null) => {
      const id = ++reqId.current;
      last.current = { channel, program };
      pictureDown();
      traceStart(channel.uid);
      setState({ channel, catchup: program, status: 'loading' });
      const fail = (error: string) => {
        if (id === reqId.current) pictureUp();
        if (id === reqId.current) setState({ channel, catchup: program, status: 'error', error });
      };
      try {
        let url: string | null;
        let drm: DrmInfo | null = null;
        let title = channel.display_name;
        let subtitle = 'Live';

        // The running programme of a catchup channel is a restart: same route, scheduled end still ahead.
        const restart = !!program && isRestartEligible(program, channel);
        if (program) {
          url = restart
            ? await service.buildRestartStreamUrl(channel, program)
            : await service.buildCatchupStreamUrl(channel, program);
          if (!url) {
            return fail(restart ? 'Restart für diese Sendung nicht möglich' : 'Catchup für diese Sendung nicht mehr verfügbar');
          }
          title = program.title;
          subtitle = `${restart ? 'Restart' : 'Catchup'} · ${program.start_time_local ?? ''}`.trim();
        } else {
          const resolved = await service.resolveLiveStreamUrl(channel);
          url = resolved.url;
          if (!url) return fail(service.describeLiveError(resolved.error));
        }
        if (id !== reqId.current) return;

        try {
          drm = await service.getDrmInfo(channel);
        } catch {
          // A broken DRM header must not block clear streams; an encrypted one fails visibly in the player.
          drm = null;
        }
        if (program && drm && restart) {
          // Encrypted restart: the origin's begin= URL (the channel's license info is the same as for live).
          url = (await service.resolveRestartDirectUrl(channel, program)) ?? url;
        } else if (program && drm) {
          // Encrypted catchup: prefer the event's own unproxied stream and its license info.
          const event = await service.resolveEventStream(channel, program);
          if (event) {
            url = event.url;
            drm = event.drm;
          }
        }
        if (id !== reqId.current) return;
        traceMark(channel.uid, 'play');
        await backend.play({
          url,
          title,
          subtitle,
          drm,
          startBehindLiveMs: restart ? START_AT_WINDOW_START_MS : undefined,
        });
        if (restart) void ensureWindowStart(id);
        if (!program) {
          // Live only: can the viewer pause / rewind this channel? (The manifest is cached from the lookup above.)
          const seconds = await service.getTimeshiftSeconds(channel).catch(() => 0);
          if (id === reqId.current) setState((s) => ({ ...s, timeshiftSeconds: seconds }));
        }
      } catch (e) {
        fail(e instanceof Error && e.message ? e.message : 'Wiedergabe fehlgeschlagen');
      }
    },
    [service, backend, ensureWindowStart]
  );

  /**
   * Pause or rewind live TV: swaps the plain live stream for the provider's DVR-window stream and
   * continues at the same wall-clock time (plus offsetMs, negative = back), paused or playing.
   * Plain live keeps playing unless the swap really starts. 'unsupported' = the app build or the
   * stream gives no position to line up with.
   */
  const enterTimeshift = useCallback(
    async (offsetMs: number, paused: boolean): Promise<'ok' | 'unavailable' | 'unsupported' | 'failed'> => {
      const cur = stateRef.current;
      const channel = cur.channel;
      if (!channel || cur.catchup || cur.recording || cur.event || cur.vod || cur.timeshift || !cur.timeshiftSeconds) {
        return 'unavailable';
      }
      const id = ++reqId.current;
      try {
        const before = await backend.status();
        const epoch = before.epochMs ?? -1;
        const behind = before.liveOffsetMs ?? -1;
        if (epoch <= 0 && behind < 0) return 'unsupported';
        const stream = await service.resolveTimeshiftStream(channel);
        if (!stream || id !== reqId.current) return 'failed';
        const req: NativePlayRequest = {
          url: stream.url,
          title: channel.display_name,
          subtitle: 'Timeshift',
          drm: stream.drm,
          startPaused: paused,
        };
        if (epoch > 0) req.startEpochMs = epoch + offsetMs;
        else req.startBehindLiveMs = Math.max(0, behind - offsetMs);
        setState((s) => ({ ...s, timeshift: true, status: 'loading' }));
        await backend.play(req);
        return 'ok';
      } catch {
        // If the swap had already begun, Retry (OK) starts plain live again.
        if (id === reqId.current && stateRef.current.timeshift) {
          setState((s) => ({ ...s, status: 'error', error: 'Timeshift fehlgeschlagen' }));
        }
        return 'failed';
      }
    },
    [service, backend]
  );

  const playChannel = useCallback((channel: TvChannel) => start(channel, null), [start]);
  const playCatchup = useCallback((channel: TvChannel, program: Program) => start(channel, program), [start]);

  /** A finished or running recording. The channel on screen stays in `state.channel`, so Back can return to it. */
  const playRecording = useCallback(
    async (item: RecordingItem) => {
      const id = ++reqId.current;
      last.current = { recording: item };
      setState((s) => ({ channel: s.channel, catchup: null, recording: item, status: 'loading' }));
      const fail = (error: string) => {
        if (id === reqId.current) setState((s) => ({ channel: s.channel, catchup: null, recording: item, status: 'error', error }));
      };
      try {
        const target = await recordingBackend(item.source).resolvePlayback(item);
        if (id !== reqId.current) return;
        await backend.play({
          url: target.url,
          title: item.title,
          subtitle: ['Aufnahme', item.channelName].filter(Boolean).join(' · '),
          drm: target.drm,
        });
      } catch (e) {
        fail(e instanceof Error && e.message ? e.message : 'Wiedergabe fehlgeschlagen');
      }
    },
    [backend]
  );

  /** A live (or just ended) event. Like recordings, the channel on screen stays in `state.channel` for Back. */
  const playEvent = useCallback(
    async (item: EventItem) => {
      const id = ++reqId.current;
      last.current = { event: item };
      setState((s) => ({ channel: s.channel, catchup: null, event: item, status: 'loading' }));
      const fail = (error: string) => {
        if (id === reqId.current) setState((s) => ({ channel: s.channel, catchup: null, event: item, status: 'error', error }));
      };
      try {
        const target = await resolveEventPlayback(item);
        if (id !== reqId.current) return;
        await backend.play({
          url: target.url,
          title: item.title,
          subtitle: ['Event', item.subtitle || item.channel].filter(Boolean).join(' · '),
          drm: target.drm,
        });
      } catch (e) {
        fail(e instanceof Error && e.message ? e.message : 'Wiedergabe fehlgeschlagen');
      }
    },
    [backend]
  );

  /** A VOD video. Like recordings and events, the channel on screen stays in `state.channel` for Back. */
  const playVod = useCallback(
    async (item: VodVideo) => {
      const id = ++reqId.current;
      last.current = { vod: item };
      setState((s) => ({ channel: s.channel, catchup: null, vod: item, status: 'loading' }));
      const fail = (error: string) => {
        if (id === reqId.current) setState((s) => ({ channel: s.channel, catchup: null, vod: item, status: 'error', error }));
      };
      try {
        const target = await resolveVodPlayback(item);
        if (id !== reqId.current) return;
        await backend.play({
          url: target.url,
          title: item.name,
          subtitle: ['VOD', episodeTag(item), item.seriesTitle].filter(Boolean).join(' · '),
          drm: target.drm,
        });
      } catch (e) {
        fail(e instanceof Error && e.message ? e.message : 'Wiedergabe fehlgeschlagen');
      }
    },
    [backend]
  );

  const retry = useCallback(() => {
    const l = last.current;
    if (!l) return;
    if ('recording' in l) void playRecording(l.recording);
    else if ('event' in l) void playEvent(l.event);
    else if ('vod' in l) void playVod(l.vod);
    else void start(l.channel, l.program);
  }, [start, playRecording, playEvent, playVod]);

  return { state, playChannel, playCatchup, playRecording, playEvent, playVod, enterTimeshift, retry };
}
