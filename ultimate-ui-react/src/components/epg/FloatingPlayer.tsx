import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import type { DrmInfo } from '@/lib/drm';
import { unwrapLicense, wrapChallenge } from '@/lib/drmFormat';
import { useToast } from '@/lib/toast';
import { isNative } from '@/lib/platform';
import { playNative } from '@/lib/nativePlayer';
import { vodService } from '@/services/vodService';
import type { VodArt } from '@/lib/vodMeta';
import { trackProgress } from '@/lib/trackProgress';
import type { BookmarkTarget } from '@/lib/bookmarks';
import { upNextCountdown, type UpNextEntry, type UpNextSource } from '@/lib/upNext';
import { UpNextCard } from '@/components/vod/UpNextCard';
import {
  START_AT_WINDOW_START_MS,
  clampToRange,
  formatLag,
  isNearLive,
  lagBehindLive,
  resumePosition,
  type SeekRange,
} from '@/lib/timeshift';

export interface PlayerState {
  url: string;
  title: string;
  subtitle?: string;
  /** Set for DRM-protected streams; absent for unencrypted ones. */
  drm?: DrmInfo | null;
  /** Live channel whose provider keeps a seekable window (pause / rewind). Web player only. */
  timeshift?: TimeshiftSource | null;
  /**
   * Restart of a running programme: the manifest is dynamic, but its window starts at the programme
   * start. Players begin dynamic streams at the live edge, so start at the window start instead.
   */
  startAtWindowStart?: boolean;
  /** VOD title: resume at the saved position and keep saving it (web player only). */
  bookmark?: BookmarkTarget;
  /** VOD episode: what plays after it. Asked once, shortly after the start; the card shows before the end. */
  upNext?: UpNextSource;
}

export interface TimeshiftSource {
  /** Seekable history the provider offers, in seconds. */
  windowSeconds: number;
  /** 'provider' (default): the provider's DVR window; 'local': ultimate-recording's buffer that starts at the pause. */
  origin?: 'provider' | 'local';
  /** Called when the viewer returns to plain live or the player closes (ends a local session). */
  release?: () => void;
  /**
   * The same channel as the provider's DVR-window stream, asked for only when
   * the viewer pauses or rewinds. null = not available.
   */
  resolve: () => Promise<{ url: string; drm: DrmInfo | null } | null>;
}

/** Shaka's seekable range, or null when it has none (yet). */
function seekRangeOf(player: any): SeekRange | null {
  try {
    const r = player?.seekRange?.();
    return r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start
      ? { start: r.start, end: r.end }
      : null;
  } catch {
    return null;
  }
}

interface Props {
  state: PlayerState | null;
  onClose: () => void;
}

/**
 * Two refs, two purposes:
 *   - shakaRef: the shaka namespace, populated once by the dynamic import
 *   - playerRef: the shaka.Player instance for the currently-loaded stream
 *
 * These must NOT share a ref. Keeping them together caused the second
 * play() call to fall through to native <video> because effect 2 runs
 * synchronously on state change, before the async import has re-populated
 * the namespace ref.
 *
 * Additional invariants (review, set 6):
 *   - destroyPlayer() nulls playerRef BEFORE starting the async destroy and
 *     records the promise; the next init() awaits it so a new shaka.Player
 *     never attaches to a video element still owned by the previous one
 *     (shaka-player#1004: "the video element is owned by the Player
 *     instance until destroy() is resolved").
 *   - An init() that was cancelled after load() only clears/nulls the ref
 *     when it still points at ITS OWN instance — a stale init must never
 *     untrack the next player's ref.
 *   - minimize hides .player-content via CSS (display: none). The <video>
 *     element is never unmounted mid-playback: audio keeps running and
 *     the playhead survives restore. (Unmounting left playerRef pointing
 *     at a detached element with nothing re-attaching on restore.)
 *   - If shaka fails to load the stream, we fall back to video.src —
 *     native <video> still plays HLS in Safari and plain files elsewhere.
 *   - Android app (Capacitor): no Shaka at all. The stream is handed to the
 *     native ExoPlayer (Media3) activity and this component renders nothing.
 *   - Timeshift (state.timeshift): plain live is played exactly as before. Only
 *     when the viewer pauses or rewinds, the SAME Shaka instance loads the
 *     provider's DVR-window stream and continues at the same wall-clock time.
 *     The license filter reads drmRef (not the load-time closure) so the
 *     switch can bring its own license info.
 */
export function FloatingPlayer({ state, onClose }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const shakaRef = useRef<any>(null); // shaka namespace
  const playerRef = useRef<any>(null); // shaka.Player instance
  const destroyPromiseRef = useRef<Promise<void> | null>(null);
  const [minimized, setMinimized] = useState(false);
  // VOD artwork over the picture; a bonus, so failures stay silent.
  const [art, setArt] = useState<VodArt>();
  const artProvider = state?.bookmark?.provider;
  const artId = state?.bookmark?.id;
  useEffect(() => {
    setArt(undefined);
    if (!artProvider || !artId) return;
    const c = new AbortController();
    vodService
      .detail(artProvider, artId, c.signal)
      .then((m) => !c.signal.aborted && setArt(m?.art))
      .catch(() => undefined);
    return () => c.abort();
  }, [artProvider, artId]);
  const [shakaReady, setShakaReady] = useState(false);
  const [drmError, setDrmError] = useState<string | null>(null);
  // Timeshift: 'live' = the stream as handed in, 'timeshift' = DVR-window stream.
  const [tsMode, setTsMode] = useState<'live' | 'timeshift'>('live');
  const [tsBusy, setTsBusy] = useState(false);
  // True once Shaka (not the <video src> fallback) plays the stream: the only case timeshift can switch.
  const [tsReady, setTsReady] = useState(false);
  const [lag, setLag] = useState<number | null>(null);
  const drmRef = useRef<DrmInfo | null>(null);
  const switchingRef = useRef(false);
  const tsFailedRef = useRef(false);
  const { showToast } = useToast();
  const toastRef = useRef(showToast);
  toastRef.current = showToast;
  const reduced = useReducedMotion();
  const native = isNative();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Android app: hand the stream to ExoPlayer and reset the state, so the
  // same item can be played again after the native player is closed.
  useEffect(() => {
    if (!native || !state) return;
    (async () => {
      // Plain live starts as always. The timeshift stream travels along and the native player swaps to
      // it only when the viewer pauses or seeks back; if it cannot be resolved there is no timeshift.
      let timeshift = null;
      try {
        // A local session would start buffering right away; native playback has no local timeshift.
        timeshift = state.timeshift?.origin === 'local' ? null : ((await state.timeshift?.resolve()) ?? null);
      } catch {
        timeshift = null;
      }
      await playNative({
        url: state.url,
        title: state.title,
        subtitle: state.subtitle,
        drm: state.drm,
        timeshift,
        startBehindLiveMs: state.startAtWindowStart ? START_AT_WINDOW_START_MS : undefined,
      });
    })().catch((e) => toastRef.current(`Player-Fehler: ${(e as Error).message}`, 'error'));
    onCloseRef.current();
  }, [state, native]);

  // Load shaka lazily the first time the player mounts. Keeps the main
  // bundle small (shaka is ~800 KB raw) and makes it optional — a user
  // who never plays a stream never downloads it.
  useEffect(() => {
    if (!state || native) return;
    let cancelled = false;
    (async () => {
      try {
        const mod = await import('shaka-player/dist/shaka-player.compiled');
        if (!cancelled) {
          shakaRef.current = mod.default; // namespace, NOT instance
          setShakaReady(true);
        }
      } catch (e) {
        console.error('Failed to load shaka-player:', e);
        if (!cancelled) setShakaReady(true); // proceed with native <video>
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state, native]);

  // Play when a new state arrives AND shaka has had a chance to load.
  // NOTE: keys on `state` object identity. Callers must set a NEW object
  // per play action (EPGPage does — setPlayer runs only inside event
  // handlers), never re-derive it during render, or playback restarts.
  useEffect(() => {
    if (native || !state || !videoRef.current || !shakaReady) return;
    const video = videoRef.current;
    const shaka = shakaRef.current; // namespace
    setDrmError(null);
    setTsMode('live');
    setTsBusy(false);
    setTsReady(false);
    setLag(null);
    switchingRef.current = false;
    tsFailedRef.current = false;
    drmRef.current = state.drm ?? null;
    let cancelled = false;
    const tracker = state.bookmark ? trackProgress(video, state.bookmark) : null;

    // Tear down the current instance. unload()/destroy() reject
    // asynchronously, so .catch — a try/catch around the call catches
    // nothing. The promise is recorded so the next init() can wait for
    // the video element to be fully released.
    const destroyPlayer = () => {
      const player = playerRef.current;
      playerRef.current = null;
      if (player?.destroy) {
        try {
          destroyPromiseRef.current = player.destroy().catch(() => {});
        } catch {}
      }
    };

    const isAdaptiveUrl = (url: string) => {
      try {
        const pathname = new URL(url, window.location.href).pathname;
        return pathname.endsWith('.mpd') || pathname.endsWith('.m3u8');
      } catch {
        return url.includes('.mpd') || url.includes('.m3u8');
      }
    };

    // Shown in the player AND as a toast: the player box alone is easy to miss.
    const reportDrmError = (msg: string) => {
      if (cancelled) return;
      setDrmError(msg);
      toastRef.current(msg, 'error');
    };

    const init = async () => {
      // Wait out any in-flight destroy from the previous play so the
      // video element is fully released before a new Player attaches.
      await destroyPromiseRef.current;
      const resumeAt = tracker ? await tracker.startAt() : 0;
      if (cancelled) return;

      // Native <video> paths: seek once the length is known, then start saving.
      const setVideoSrc = () => {
        video.src = state.url;
        if (!tracker) return;
        video.addEventListener(
          'loadedmetadata',
          () => {
            if (cancelled) return;
            if (resumeAt) video.currentTime = resumeAt;
            tracker.start();
          },
          { once: true }
        );
      };

      if (shaka?.Player && isAdaptiveUrl(state.url)) {
        try {
          // Browsers expose EME (Widevine) only on HTTPS or localhost.
          if (state.drm && !window.isSecureContext) {
            reportDrmError(
              'DRM-Streams brauchen HTTPS oder localhost - diese Seite wird über unsicheres HTTP geladen'
            );
            return;
          }
          const player = new shaka.Player(video);
          player.configure({
            streaming: { bufferingGoal: 30, rebufferingGoal: 2 },
          });
          if (!state.drm) {
            // The backend says this stream is unencrypted (no DRM header):
            // treat it as clear even if the MPD carries ContentProtection
            // tags, so Shaka never needs EME for it.
            player.configure({ manifest: { dash: { ignoreDrmInfo: true } } });
          } else {
            const { servers } = state.drm;
            player.configure({ drm: { servers } });
            // License requests need the headers from X-Kodi-Drm-Configs
            // (e.g. CID), some also a custom body (req_data/wrapper).
            // Reads drmRef so a timeshift switch can replace the license info.
            player.getNetworkingEngine().registerRequestFilter(
              (type: number, request: any) => {
                if (type !== shaka.net.NetworkingEngine.RequestType.LICENSE) return;
                const current = drmRef.current;
                if (!current) return;
                const ks = Object.keys(current.servers).find(
                  (k) => current.servers[k] === request.uris[0]
                );
                Object.assign(request.headers, ks ? current.headers[ks] : {});
                const format = ks ? current.formats[ks] : undefined;
                if (format && request.body) {
                  const body = ArrayBuffer.isView(request.body)
                    ? new Uint8Array(request.body.buffer, request.body.byteOffset, request.body.byteLength)
                    : new Uint8Array(request.body);
                  request.body = wrapChallenge(format, body);
                }
              }
            );
            player.getNetworkingEngine().registerResponseFilter(
              (type: number, response: any) => {
                if (type !== shaka.net.NetworkingEngine.RequestType.LICENSE) return;
                const current = drmRef.current;
                if (!current) return;
                const uri = response.originalUri || response.uri;
                const ks = Object.keys(current.servers).find((k) => current.servers[k] === uri);
                const format = ks ? current.formats[ks] : undefined;
                if (!format) return;
                const data = ArrayBuffer.isView(response.data)
                  ? new Uint8Array(response.data.buffer, response.data.byteOffset, response.data.byteLength)
                  : new Uint8Array(response.data);
                response.data = unwrapLicense(format, data);
              }
            );
          }
          playerRef.current = player; // instance, not namespace
          await player.load(state.url, resumeAt || undefined);
          if (!cancelled) tracker?.start();
          if (state.startAtWindowStart && !cancelled) {
            const range = seekRangeOf(player);
            console.info('[restart] after load', {
              range,
              windowSeconds: range ? Math.round(range.end - range.start) : null,
              currentTime: video.currentTime,
              playhead: player.getPlayheadTimeAsDate?.()?.toISOString?.() ?? null,
            });
            if (range) {
              const target = range.start;
              video.currentTime = target;
              // One check once playback runs: if something moved the playhead back to the live edge,
              // seek again, and log what the player reports.
              const recheck = () => {
                video.removeEventListener('playing', recheck);
                const now = seekRangeOf(player);
                console.info('[restart] playing', { currentTime: video.currentTime, target, range: now });
                if (!cancelled && now && video.currentTime > target + 60) video.currentTime = now.start;
              };
              video.addEventListener('playing', recheck);
            }
          }
          if (!cancelled) setTsReady(true);
          if (!cancelled) {
            // shaka's load() never starts playback by itself (the native
            // path below calls play() explicitly). Autoplay can still be
            // refused by the browser; the controls stay available then.
            try {
              await video.play();
            } catch (e) {
              // Safari (and Chrome when the click is too old) refuse
              // unmuted autoplay once async work has passed since the
              // click. Muted autoplay is always allowed: start muted and
              // let the user unmute via the controls.
              if (!cancelled && (e as any)?.name === 'NotAllowedError') {
                console.warn('[player] autoplay refused, starting muted');
                video.muted = true;
                try {
                  await video.play();
                } catch {}
              }
            }
          }
          if (cancelled) {
            // Only untrack OUR instance — a newer init may have already
            // installed its own. The effect cleanup's destroyPlayer()
            // may already have destroyed us; double-destroy is caught.
            if (playerRef.current === player) {
              playerRef.current = null;
            }
            try {
              player.destroy()?.catch(() => {});
            } catch {}
          }
        } catch (e) {
          console.error('Shaka load error', e);
          // Category 6 = DRM. Falling back to <video src> cannot help there.
          if ((e as any)?.category === 6) {
            const code = (e as any).code;
            reportDrmError(
              code === 6020
                ? window.isSecureContext
                  ? 'Dieser Browser bietet keine DRM-Unterstützung (EME/Widevine nicht verfügbar, Fehler 6020)'
                  : 'DRM-Streams brauchen HTTPS oder localhost - diese Seite wird über unsicheres HTTP geladen (Fehler 6020)'
                : state.drm
                  ? `DRM-Fehler ${code}: Widevine-Lizenz konnte nicht geholt werden`
                  : `DRM-Fehler ${code}`
            );
            return;
          }
          if (!cancelled) {
            // Shaka could not load it (unsupported browser, bad manifest):
            // fall back to native <video> — Safari still plays HLS.
            setVideoSrc();
            try {
              await video.play();
            } catch {}
          }
        }
      } else {
        setVideoSrc();
        try {
          await video.play();
        } catch {
          // autoplay blocked; user has controls
        }
      }
    };

    init();

    return () => {
      cancelled = true;
      tracker?.stop(); // before the video is reset
      destroyPlayer();
      if (video.src) {
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [state, shakaReady, native]);

  /**
   * Leave plain live for the DVR-window stream and continue at the same
   * wall-clock time (plus offsetSec). resume=false keeps the picture paused
   * (the viewer pressed pause), resume=true keeps playing (rewind buttons).
   */
  const enterTimeshift = useCallback(
    async (offsetSec: number, resume: boolean) => {
      const ts = state?.timeshift;
      const video = videoRef.current;
      const player = playerRef.current;
      if (!state || !ts || !video || !player || switchingRef.current) return;
      switchingRef.current = true;
      setTsBusy(true);
      const before = seekRangeOf(player);
      const savedAt: Date | null = player.getPlayheadTimeAsDate?.() ?? null;
      const behindLiveSeconds = before ? lagBehindLive(video.currentTime, before) : 0;
      try {
        const stream = await ts.resolve();
        if (!stream) throw new Error('nicht verfügbar');
        if (playerRef.current !== player) return; // player was replaced meanwhile
        drmRef.current = stream.drm;
        if (stream.drm) player.configure({ drm: { servers: stream.drm.servers } });
        await player.load(stream.url);
        if (playerRef.current !== player) return;
        const range = seekRangeOf(player);
        if (range) {
          video.currentTime = resumePosition({
            savedAt,
            loadedAt: player.getPlayheadTimeAsDate?.() ?? null,
            currentTime: video.currentTime,
            behindLiveSeconds,
            range,
            offsetSec,
          });
        }
        setTsMode('timeshift');
        if (resume) {
          try {
            await video.play();
          } catch {}
        } else {
          video.pause();
        }
      } catch (e) {
        console.error('Timeshift switch failed', e);
        if (playerRef.current !== player) return;
        tsFailedRef.current = true; // never retry in a loop; plain live keeps working
        state.timeshift?.release?.();
        toastRef.current(`Timeshift fehlgeschlagen: ${(e as Error).message}`, 'error');
        // Back to the stream we came from.
        drmRef.current = state.drm ?? null;
        try {
          if (state.drm) player.configure({ drm: { servers: state.drm.servers } });
          await player.load(state.url);
          await video.play();
        } catch {}
        setTsMode('live');
      } finally {
        switchingRef.current = false;
        setTsBusy(false);
      }
    },
    [state]
  );

  // Pausing plain live starts timeshift (paused at the same picture), so the
  // viewer can come back after minutes. Not while switching or after a failure.
  useEffect(() => {
    const video = videoRef.current;
    if (native || !video || !state?.timeshift || tsMode !== 'live') return;
    const onPause = () => {
      if (switchingRef.current || tsFailedRef.current || video.ended || !playerRef.current) return;
      void enterTimeshift(0, false);
    };
    video.addEventListener('pause', onPause);
    return () => video.removeEventListener('pause', onPause);
  }, [state, native, tsMode, enterTimeshift]);

  // Distance to the live edge, once per second while in timeshift.
  useEffect(() => {
    if (native || tsMode !== 'timeshift') return;
    const tick = () => {
      const range = seekRangeOf(playerRef.current);
      const video = videoRef.current;
      setLag(range && video ? lagBehindLive(video.currentTime, range) : null);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [native, tsMode, state]);

  // A new stream or closing the player ends the local timeshift session (if any).
  useEffect(
    () => () => {
      state?.timeshift?.release?.();
    },
    [state]
  );

  const seekBy = (deltaSec: number) => {
    const video = videoRef.current;
    if (!video || tsBusy) return;
    if (tsMode === 'live') {
      if (deltaSec < 0) void enterTimeshift(deltaSec, true);
      return;
    }
    const range = seekRangeOf(playerRef.current);
    if (range) video.currentTime = clampToRange(video.currentTime + deltaSec, range);
    if (video.paused) void video.play().catch(() => {});
  };

  const goLive = async () => {
    const video = videoRef.current;
    const player = playerRef.current;
    if (!video || !player || tsBusy || tsMode !== 'timeshift') return;
    const ts = state?.timeshift;
    if (ts?.origin === 'local' && state) {
      // The local buffer trails the real live edge by a few seconds: go back to the origin's live stream
      // (the local session lingers for its grace period, so pausing again right away is cheap).
      switchingRef.current = true;
      setTsBusy(true);
      try {
        drmRef.current = state.drm ?? null;
        if (state.drm) player.configure({ drm: { servers: state.drm.servers } });
        await player.load(state.url);
        if (playerRef.current !== player) return;
        setTsMode('live');
        setLag(null);
        ts.release?.();
        await video.play().catch(() => {});
      } catch (e) {
        toastRef.current(`Zurück zu Live fehlgeschlagen: ${(e as Error).message}`, 'error');
      } finally {
        switchingRef.current = false;
        setTsBusy(false);
      }
      return;
    }
    if (typeof player.goToLive === 'function') player.goToLive();
    else {
      const range = seekRangeOf(player);
      if (range) video.currentTime = range.end;
    }
    void video.play().catch(() => {});
  };

  // Binge watching: the next episode is looked up once the video runs; the card shows during the last
  // seconds and counts down to the end, when the next one starts by itself.
  const [upNext, setUpNext] = useState<UpNextEntry | null>(null);
  const [upLeft, setUpLeft] = useState<number | null>(null);
  const upNextRef = useRef<UpNextEntry | null>(null);
  const upDismissed = useRef(false);

  useEffect(() => {
    upNextRef.current = null;
    upDismissed.current = false;
    setUpNext(null);
    setUpLeft(null);
    const video = videoRef.current;
    const source = state?.upNext;
    if (native || !video || !source) return;
    let cancelled = false;
    let asked = false;
    const onTime = () => {
      if (!asked && video.currentTime >= 5) {
        asked = true;
        source()
          .then((entry) => {
            if (cancelled || !entry) return;
            upNextRef.current = entry;
            setUpNext(entry);
          })
          .catch(() => undefined); // nothing follows
      }
      setUpLeft(upNextRef.current && !upDismissed.current ? upNextCountdown(video.currentTime, video.duration) : null);
    };
    const onEnded = () => {
      const entry = upNextRef.current;
      if (entry && !upDismissed.current) {
        upDismissed.current = true;
        entry.start();
      }
    };
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('ended', onEnded);
    return () => {
      cancelled = true;
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('ended', onEnded);
    };
  }, [state, native]);

  const startUpNext = () => {
    const entry = upNextRef.current;
    if (!entry) return;
    upDismissed.current = true;
    setUpLeft(null);
    entry.start();
  };
  const dismissUpNext = () => {
    upDismissed.current = true;
    setUpLeft(null);
  };

  if (native) return null;

  return (
    <AnimatePresence>
      {state && (
        <motion.div
          className="floating-player"
          initial={reduced ? false : { opacity: 0, y: 100 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0, y: 100 }}
          transition={{ type: 'spring', stiffness: 320, damping: 30 }}
          drag={!minimized}
          dragMomentum={false}
          dragElastic={0.05}
          style={{ cursor: 'default' }}
        >
          <div className="player-header">
            <h4>{state.title}</h4>
            <div className="player-controls">
              <button
                className="player-minimize"
                onClick={() => setMinimized((v) => !v)}
                aria-label="Minimieren"
              >
                {minimized ? '□' : '−'}
              </button>
              <button
                className="player-close"
                onClick={onClose}
                aria-label="Schließen"
              >
                ×
              </button>
            </div>
          </div>
          {/* Never unmount the <video> for minimize — display:none keeps
              playback running and the element alive for shaka. */}
          <div
            className={
              minimized ? 'player-content player-content--hidden' : 'player-content'
            }
          >
            <div className="player-video">
              <video ref={videoRef} id="floating-video" controls playsInline />
              {art?.clearlogo && <img className="player-art player-art--logo" src={art.clearlogo} alt="" referrerPolicy="no-referrer" />}
              {art?.poster && <img className="player-art player-art--poster" src={art.poster} alt="" referrerPolicy="no-referrer" />}
              {upNext && upLeft !== null && (
                <UpNextCard entry={upNext} secondsLeft={upLeft} onStart={startUpNext} onDismiss={dismissUpNext} />
              )}
            </div>
            {state.timeshift && tsReady && (
              <div className="player-timeshift" role="group" aria-label="Timeshift">
                <button type="button" onClick={() => seekBy(-300)} disabled={tsBusy} title="5 Minuten zurück">
                  −5 min
                </button>
                <button type="button" onClick={() => seekBy(-30)} disabled={tsBusy} title="30 Sekunden zurück">
                  −30 s
                </button>
                <button
                  type="button"
                  onClick={() => seekBy(30)}
                  disabled={tsBusy || tsMode === 'live'}
                  title="30 Sekunden vor"
                >
                  +30 s
                </button>
                <button
                  type="button"
                  className={
                    tsMode === 'live' || isNearLive(lag)
                      ? 'player-timeshift-live is-live'
                      : 'player-timeshift-live'
                  }
                  onClick={goLive}
                  disabled={tsBusy || tsMode === 'live'}
                  title="Zum Live-Bild"
                >
                  {tsMode === 'live' || lag === null || isNearLive(lag)
                    ? '● Live'
                    : `${formatLag(lag)} · Live`}
                </button>
              </div>
            )}
            <div className="player-info">
              <div className="player-info-title">{state.title}</div>
              {state.subtitle && (
                <div className="player-info-subtitle">{state.subtitle}</div>
              )}
              {drmError && (
                <div className="player-info-subtitle" role="alert">
                  {drmError}
                </div>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
