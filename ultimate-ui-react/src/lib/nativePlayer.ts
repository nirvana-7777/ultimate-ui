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
  /**
   * Android TV swap from plain live to the timeshift stream: continue at this wall-clock time
   * (ms since the Unix epoch, see PlayerStatus.epochMs) ...
   */
  startEpochMs?: number;
  /** ... or, when the stream has no wall-clock time, this far behind the live edge. */
  startBehindLiveMs?: number;
  /** Start paused (the viewer pressed pause). */
  startPaused?: boolean;
  /**
   * Phone: the same live channel as the provider's DVR-window stream. The full-screen player keeps
   * playing plain live and swaps to it only when the viewer pauses or seeks back.
   */
  timeshift?: { url: string; drm?: DrmInfo | null; headers?: Record<string, string> } | null;
}

export interface PluginListenerHandle {
  remove(): Promise<void>;
}

export interface EmbeddedStateEvent {
  state: 'buffering' | 'firstframe' | 'mark' | 'playing' | 'ended' | 'error' | 'stopped';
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

/** Position and state of the embedded player (durationMs -1 = unknown). */
export interface PlayerStatus {
  positionMs: number;
  durationMs: number;
  playing: boolean;
  seekable: boolean;
  live: boolean;
  /** Wall-clock time of the playhead (ms since the Unix epoch), -1 = unknown. Absent in older app builds. */
  epochMs?: number;
  /** Distance behind the live edge, -1 = unknown or not live. Absent in older app builds. */
  liveOffsetMs?: number;
}

export interface NativeAudioTrack {
  /** Position in this list; what selectAudioTrack() expects. */
  index: number;
  language: string;
  label: string;
  /** Channel count, -1 = unknown. */
  channels: number;
  codec: string;
  bitrate: number;
  /** Audio description for the visually impaired. */
  descriptive: boolean;
  selected: boolean;
}

export interface NativeTextTrack {
  index: number;
  language: string;
  label: string;
  forced: boolean;
  hearingImpaired: boolean;
  selected: boolean;
}

export interface NativeTracks {
  audio: NativeAudioTrack[];
  text: NativeTextTrack[];
  /** Subtitles are switched on for this stream. */
  textEnabled: boolean;
}

/** Audio quality the player prefers: stream default, at most two channels, or Dolby Digital (AC-3) first. */
export type AudioQuality = 'auto' | 'stereo' | 'ac3';

export interface EmbeddedLayout {
  fullscreen: boolean;
  /** Pixels (not CSS px). Ignored when fullscreen. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

type PlayOptions = Omit<NativePlayRequest, 'drm' | 'timeshift'> & {
  drm?: DrmInfo;
  timeshift?: { url: string; drm?: DrmInfo; headers?: Record<string, string> } | null;
};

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
  /** Writes to the Android log (tag UltimateZap), also in release builds. */
  log(options: { message: string }): Promise<void>;
  /** Subtitles of the embedded player: off by default, whatever the stream marks as default. */
  setSubtitlesEnabled(options: { enabled: boolean }): Promise<void>;
  /** Preferred audio language ("" = stream default) and quality; applied to every stream that starts. */
  setAudioPreferences(options: { language: string; quality: AudioQuality }): Promise<void>;
  /** Position, duration and play state: drives the transport bar of catchup and recordings. */
  playerStatus(): Promise<PlayerStatus>;
  /** Toggles pause (or sets it); resolves the new state. */
  embeddedPlayPause(options?: { playing?: boolean }): Promise<{ playing: boolean }>;
  embeddedSeekTo(options: { positionMs: number }): Promise<void>;
  /** Audio and subtitle tracks of the running stream. */
  getTracks(): Promise<NativeTracks>;
  selectAudioTrack(options: { index: number }): Promise<void>;
  /** index -1 = subtitles off for this stream. */
  selectTextTrack(options: { index: number }): Promise<void>;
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
  const timeshift = req.timeshift ? { ...req.timeshift, drm: req.timeshift.drm ?? undefined } : undefined;
  return nativePlayer().play({ ...req, drm: req.drm ?? undefined, timeshift });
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
