import type { DrmInfo } from '@/lib/drm';
import { registerNativePlugin } from '@/lib/platform';

/** What the native ExoPlayer activity needs (see NativePlayerPlugin.java). */
export interface NativePlayRequest {
  url: string;
  title: string;
  subtitle?: string;
  /** null/absent = unencrypted. */
  drm?: DrmInfo | null;
  /** Extra HTTP headers for manifest and segment requests. */
  headers?: Record<string, string>;
}

interface NativePlayerPlugin {
  play(options: Omit<NativePlayRequest, 'drm'> & { drm?: DrmInfo }): Promise<void>;
  download(options: { url: string; filename: string }): Promise<void>;
}

let plugin: NativePlayerPlugin | null | undefined;

function native(): NativePlayerPlugin {
  if (plugin === undefined) plugin = registerNativePlugin<NativePlayerPlugin>('NativePlayer');
  if (!plugin) throw new Error('Natives Player-Plugin nicht verfügbar');
  return plugin;
}

/** Opens the full-screen ExoPlayer (Media3) activity. Resolves once it is started. */
export function playNative(req: NativePlayRequest): Promise<void> {
  return native().play({ ...req, drm: req.drm ?? undefined });
}

/** Hands a file URL to Android's DownloadManager (notification + Downloads folder). */
export function downloadNative(url: string, filename: string): Promise<void> {
  return native().download({ url, filename });
}
