import { api, localRecordingsConfig } from '@/lib/api';
import type { TimeshiftSource } from '@/components/epg/FloatingPlayer';
import type { Channel } from '@/lib/types';

const HEARTBEAT_MS = 15_000;
/** Upper bound of ultimate-recording's buffer (UR_TIMESHIFT_DEFAULT_WINDOW_S); only used for display. */
const DEFAULT_WINDOW_SECONDS = 7200;

const newClientId = (): string =>
  (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`).slice(0, 32);

/**
 * Timeshift for channels whose provider keeps no seekable window: ultimate-recording mirrors the live
 * stream from the moment the viewer pauses (nothing is buffered before that). Plain live is played from
 * the origin exactly as before; `resolve()` starts the session and returns the service's own manifest.
 *
 * Protected (DRM) streams are not offered; the service rejects them anyway (409).
 */
export function createLocalTimeshift(channel: Channel, windowSeconds = DEFAULT_WINDOW_SECONDS): TimeshiftSource {
  const clientId = newClientId();
  let sessionId: string | null = null;
  let beat: number | null = null;
  const base = '/api/local-recordings/sessions';

  const stopBeat = () => {
    if (beat !== null) window.clearInterval(beat);
    beat = null;
  };

  const release = () => {
    stopBeat();
    if (!sessionId) return;
    const id = sessionId;
    sessionId = null;
    // The service keeps the session for its grace period, so pausing again right away costs nothing.
    void api.delete(`${base}/${encodeURIComponent(id)}?client_id=${encodeURIComponent(clientId)}`).catch(() => {});
  };

  return {
    origin: 'local',
    windowSeconds,
    release,
    async resolve() {
      const res = await api.post<any>(base, {
        provider: channel.provider,
        channel_id: String(channel.id),
        paused_at: Date.now() / 1000,
        client_id: clientId,
      });
      const id = String(res?.session_id ?? '');
      if (!id) return null;
      sessionId = id;
      stopBeat();
      beat = window.setInterval(() => {
        api
          .put(`${base}/${encodeURIComponent(id)}/heartbeat`, { client_id: clientId })
          .catch(() => stopBeat()); // session gone (service restarted): nothing left to keep alive
      }, HEARTBEAT_MS);
      // The browser reaches the service under the UI's public_url (UR_PUBLIC_URL may differ behind a proxy).
      const { publicUrl } = localRecordingsConfig();
      const file = res?.format === 'dash' ? 'manifest.mpd' : 'master.m3u8';
      const url = publicUrl ? `${publicUrl}/api/v1/sessions/${encodeURIComponent(id)}/${file}` : String(res.manifest_url);
      return { url, drm: null };
    },
  };
}
