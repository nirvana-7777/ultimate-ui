import type { DrmInfo } from '@/lib/drm';
import { isNative, registerNativePlugin } from '@/lib/platform';

/** What the native ExoPlayer needs (see NativePlayerPlugin.java / PlayerSupport.java). */
export interface NativePlayRequest {
  url: string;
  title: string;
  subtitle?: string;
  /** null/absent = unencrypted. */
  drm?: DrmInfo | null;
  /** Extra HTTP headers for manifest and segment requests. */
  headers?: Record<string, string>;
}

export interface PluginListenerHandle {
  remove(): Promise<void>;
}

export interface EmbeddedStateEvent {
  state: 'buffering' | 'playing' | 'ended' | 'error' | 'stopped';
  message?: string;
}

export interface PlaybackInfo {
  decoder: string;
  hardware: boolean;
  codec: string;
  width: number;
  height: number;
  droppedFrames: number;
}

export interface EmbeddedLayout {
  fullscreen: boolean;
  /** Pixels (not CSS px). Ignored when fullscreen. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

type PlayOptions = Omit<NativePlayRequest, 'drm'> & { drm?: DrmInfo };

export interface NativePlayerPlugin {
  // Phone / tablet
  play(options: PlayOptions): Promise<void>;
  download(options: { url: string; filename: string }): Promise<void>;
  // Android TV
  deviceInfo(): Promise<{ tv: boolean }>;
  setRemoteMode(options: { enabled: boolean }): Promise<void>;
  exitApp(): Promise<void>;
  /** Android TV: fade out the native UltimateTV splash once the UI is ready. */
  hideSplash(): Promise<void>;
  /** Subtitles of the embedded player: off by default, whatever the stream marks as default. */
  setSubtitlesEnabled(options: { enabled: boolean }): Promise<void>;
  /** Decoder in use (hardware or software), codec, size and dropped frames of the running stream. */
  playbackInfo(): Promise<PlaybackInfo>;
  embeddedPlay(options: PlayOptions): Promise<void>;
  embeddedStop(): Promise<void>;
  embeddedLayout(options: EmbeddedLayout): Promise<void>;
  addListener(event: 'tvKey', cb: (data: { key: string }) => void): Promise<PluginListenerHandle>;
  addListener(
    event: 'embeddedState',
    cb: (data: EmbeddedStateEvent) => void
  ): Promise<PluginListenerHandle>;
}

let plugin: NativePlayerPlugin | null | undefined;

/** The native plugin proxy. Registered once: Capacitor warns on a second registerPlugin(). */
export function nativePlayer(): NativePlayerPlugin {
  if (plugin === undefined) plugin = registerNativePlugin<NativePlayerPlugin>('NativePlayer');
  if (!plugin) throw new Error('Natives Player-Plugin nicht verfügbar');
  return plugin;
}

/** Opens the full-screen ExoPlayer (Media3) activity. Resolves once it is started. */
export function playNative(req: NativePlayRequest): Promise<void> {
  return nativePlayer().play({ ...req, drm: req.drm ?? undefined });
}

/** Hands a file URL to Android's DownloadManager (notification + Downloads folder). */
export function downloadNative(url: string, filename: string): Promise<void> {
  return nativePlayer().download({ url, filename });
}

/**
 * Android TV? `?tv=1` forces the TV interface in any browser (development, no
 * video there), `?tv=0` forces it off. Otherwise only the native app asks the
 * device. A normal browser visit is never TV.
 */
export async function detectTv(): Promise<boolean> {
  const forced = new URLSearchParams(window.location.search).get('tv');
  if (forced === '1') return true;
  if (forced === '0' || !isNative()) return false;
  try {
    const native = nativePlayer();
    // The activity outlives a page reload ("Server ändern"): drop key forwarding and video left over from before.
    void native.setRemoteMode({ enabled: false }).catch(() => undefined);
    void native.embeddedStop().catch(() => undefined);
    return !!(await native.deviceInfo()).tv;
  } catch {
    return false;
  }
}
