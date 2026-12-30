import {
  nativePlayer,
  type AudioQuality,
  type EmbeddedStateEvent,
  type NativePlayRequest,
  type NativeTracks,
  type PlayerStatus,
} from '@/lib/nativePlayer';
import { isNative } from '@/lib/platform';

export type VideoState = EmbeddedStateEvent['state'];

export interface VideoEvent {
  state: VideoState;
  message?: string;
}

/** CSS-pixel rectangle; null = full screen. */
export interface VideoRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The picture behind the TV interface. In the Android app this is ExoPlayer in
 * a native view below the (transparent) WebView. In a browser (?tv=1) there is
 * no video: a stub reports "playing" so the interface can be developed there.
 */
export interface TvBackend {
  readonly native: boolean;
  play(req: NativePlayRequest): Promise<void>;
  stop(): Promise<void>;
  setLayout(rect: VideoRect | null): Promise<void>;
  onState(cb: (e: VideoEvent) => void): () => void;
  onKey(cb: (key: string) => void): () => void;
  setRemoteMode(enabled: boolean): Promise<void>;
  exit(): Promise<void>;
  hideSplash(): Promise<void>;
  log(message: string): Promise<void>;
  setSubtitles(enabled: boolean): Promise<void>;
  setAudioPreferences(language: string, quality: AudioQuality): Promise<void>;
  status(): Promise<PlayerStatus>;
  /** Toggles pause; resolves true while playing. */
  playPause(): Promise<boolean>;
  seekTo(positionMs: number): Promise<void>;
  tracks(): Promise<NativeTracks>;
  selectAudio(index: number): Promise<void>;
  /** -1 = off. */
  selectText(index: number): Promise<void>;
  /** One line about the running stream's decoder, for the menu. */
  info(): Promise<string>;
}

/** Turns a Capacitor listener promise into a synchronous unsubscribe function. */
function subscribe(add: () => Promise<{ remove(): Promise<void> }>): () => void {
  let handle: { remove(): Promise<void> } | null = null;
  let cancelled = false;
  add()
    .then((h) => {
      if (cancelled) void h.remove();
      else handle = h;
    })
    .catch(() => undefined);
  return () => {
    cancelled = true;
    if (handle) void handle.remove();
  };
}

function nativeBackend(): TvBackend {
  const plugin = nativePlayer();
  return {
    native: true,
    // `timeshift` is the phone player's swap hint; on TV the interface swaps streams itself.
    play: (req) => plugin.embeddedPlay({ ...req, drm: req.drm ?? undefined, timeshift: undefined }),
    stop: () => plugin.embeddedStop(),
    setLayout: (rect) => {
      if (!rect) return plugin.embeddedLayout({ fullscreen: true });
      const dpr = window.devicePixelRatio || 1;
      return plugin.embeddedLayout({
        fullscreen: false,
        x: Math.round(rect.x * dpr),
        y: Math.round(rect.y * dpr),
        width: Math.round(rect.width * dpr),
        height: Math.round(rect.height * dpr),
      });
    },
    onState: (cb) => subscribe(() => plugin.addListener('embeddedState', cb)),
    onKey: (cb) => subscribe(() => plugin.addListener('tvKey', (d) => cb(d.key))),
    setRemoteMode: (enabled) => plugin.setRemoteMode({ enabled }),
    exit: () => plugin.exitApp(),
    hideSplash: () => plugin.hideSplash(),
    log: (message) => plugin.log({ message }),
    setSubtitles: (enabled) => plugin.setSubtitlesEnabled({ enabled }),
    setAudioPreferences: (language, quality) => plugin.setAudioPreferences({ language, quality }),
    status: () => plugin.playerStatus(),
    playPause: async () => (await plugin.embeddedPlayPause()).playing,
    seekTo: (positionMs) => plugin.embeddedSeekTo({ positionMs }),
    tracks: () => plugin.getTracks(),
    selectAudio: (index) => plugin.selectAudioTrack({ index }),
    selectText: (index) => plugin.selectTextTrack({ index }),
    info: async () => {
      const i = await plugin.playbackInfo();
      if (!i.decoder) return 'Noch kein Video gestartet';
      const size = i.width && i.height ? ` · ${i.width}×${i.height}` : '';
      return `${i.hardware ? 'Hardware' : 'SOFTWARE'}-Decoder: ${i.decoder}${size} · ${i.codec.replace('video/', '')} · ${i.droppedFrames} Frames verworfen`;
    },
  };
}

function stubBackend(): TvBackend {
  const listeners = new Set<(e: VideoEvent) => void>();
  const emit = (e: VideoEvent) => listeners.forEach((l) => l(e));
  let timer: number | undefined;
  // A fake one-hour stream so the transport bar and the context menu can be developed in a browser.
  const DURATION = 3_600_000;
  let position = 0;
  let resumedAt = Date.now();
  let playing = true;
  let audio = 0;
  let text = -1;
  const here = () => Math.min(DURATION, position + (playing ? Date.now() - resumedAt : 0));
  const rebase = (to: number) => {
    position = to;
    resumedAt = Date.now();
  };
  return {
    native: false,
    play: async (req) => {
      console.info('[tv] stub play', req.title, req.url);
      emit({ state: 'buffering' });
      rebase(0);
      playing = true;
      audio = 0;
      text = -1;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => emit({ state: 'playing' }), 400);
    },
    stop: async () => {
      window.clearTimeout(timer);
      emit({ state: 'stopped' });
    },
    setLayout: async (rect) => console.info('[tv] stub layout', rect),
    onState: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    onKey: () => () => undefined,
    setRemoteMode: async () => undefined,
    exit: async () => console.info('[tv] stub exit'),
    hideSplash: async () => undefined,
    log: async (message) => console.info(message),
    setSubtitles: async (enabled) => console.info('[tv] stub subtitles', enabled),
    setAudioPreferences: async (language, quality) => console.info('[tv] stub audio preferences', language, quality),
    status: async () => ({ positionMs: here(), durationMs: DURATION, playing, seekable: true, live: false }),
    playPause: async () => {
      rebase(here());
      playing = !playing;
      return playing;
    },
    seekTo: async (positionMs) => rebase(Math.max(0, Math.min(DURATION, positionMs))),
    tracks: async () => ({
      audio: [
        { index: 0, language: 'de', label: '', channels: 2, codec: 'audio/mp4a-latm', bitrate: 128_000, descriptive: false, selected: audio === 0 },
        { index: 1, language: 'en', label: '', channels: 6, codec: 'audio/ac3', bitrate: 384_000, descriptive: false, selected: audio === 1 },
        { index: 2, language: 'de', label: '', channels: 2, codec: 'audio/mp4a-latm', bitrate: 96_000, descriptive: true, selected: audio === 2 },
      ],
      text: [
        { index: 0, language: 'de', label: '', forced: false, hearingImpaired: false, selected: text === 0 },
        { index: 1, language: 'en', label: '', forced: false, hearingImpaired: true, selected: text === 1 },
      ],
      textEnabled: text >= 0,
    }),
    selectAudio: async (index) => {
      audio = index;
    },
    selectText: async (index) => {
      text = index;
    },
    info: async () => 'Keine native Wiedergabe (Browser)',
  };
}

export function createBackend(): TvBackend {
  return isNative() ? nativeBackend() : stubBackend();
}
