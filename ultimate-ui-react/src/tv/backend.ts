import {
  nativePlayer,
  type EmbeddedStateEvent,
  type NativePlayRequest,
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
  setSubtitles(enabled: boolean): Promise<void>;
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
    play: (req) => plugin.embeddedPlay({ ...req, drm: req.drm ?? undefined }),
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
    setSubtitles: (enabled) => plugin.setSubtitlesEnabled({ enabled }),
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
  return {
    native: false,
    play: async (req) => {
      console.info('[tv] stub play', req.title, req.url);
      emit({ state: 'buffering' });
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
    setSubtitles: async (enabled) => console.info('[tv] stub subtitles', enabled),
    info: async () => 'Keine native Wiedergabe (Browser)',
  };
}

export function createBackend(): TvBackend {
  return isNative() ? nativeBackend() : stubBackend();
}
