import { useCallback, useState } from 'react';
import type { EPGService } from '@/services/epgService';
import type { Channel, Program } from '@/lib/types';
import type { PlayerState, TimeshiftSource } from '@/components/epg/FloatingPlayer';
import { useToast } from '@/lib/toast';
import { describeCatchupError, isRestartEligible } from '@/lib/catchup';
import { apiUrl, isNative } from '@/lib/platform';
import { downloadNative } from '@/lib/nativePlayer';
import type { DrmInfo } from '@/lib/drm';
import { createLocalTimeshift } from '@/services/localTimeshift';
import { localRecordingsEnabled } from '@/services/recordingsService';

/** Play / catchup / download actions plus the floating player state. */
export function usePlayback(service: EPGService) {
  const { showToast } = useToast();
  const [player, setPlayer] = useState<PlayerState | null>(null);

  const closePlayer = useCallback(() => setPlayer(null), []);

  /**
   * DRM config of the channel's stream (null = unencrypted). A broken header
   * is toasted but never blocks playback: clear streams must keep working,
   * and an encrypted one then fails visibly in the player.
   */
  const loadDrm = useCallback(
    async (channel: Channel) => {
      try {
        return { drm: await service.getDrmInfo(channel), ok: true };
      } catch (e) {
        showToast(`${(e as Error).message} - Wiedergabe ohne DRM`, 'warning');
        return { drm: null, ok: true };
      }
    },
    [service, showToast]
  );

  /**
   * Timeshift handle for a live channel. The provider's own window always wins; without one,
   * unprotected streams fall back to ultimate-recording (web player only), which starts buffering
   * only when the viewer pauses. The player asks for the stream lazily, so plain live playback
   * never requests (or changes) anything.
   */
  const timeshiftFor = useCallback(
    async (channel: Channel, drm: DrmInfo | null): Promise<TimeshiftSource | null> => {
      const windowSeconds = await service.getTimeshiftSeconds(channel);
      if (windowSeconds > 0) {
        return { windowSeconds, resolve: () => service.resolveTimeshiftStream(channel) };
      }
      if (!drm && !isNative() && localRecordingsEnabled()) return createLocalTimeshift(channel);
      return null;
    },
    [service]
  );

  const playChannel = useCallback(
    async (channel: Channel) => {
      const { url, error } = await service.resolveLiveStreamUrl(channel);
      if (!url) {
        showToast(service.describeLiveError(error), 'warning');
        return;
      }
      const { drm, ok } = await loadDrm(channel);
      if (!ok) return;
      const timeshift = await timeshiftFor(channel, drm);
      setPlayer({ url, title: channel.display_name, subtitle: 'Live Stream', drm, timeshift });
    },
    [service, showToast, loadDrm, timeshiftFor]
  );

  const playProgram = useCallback(
    async (channel: Channel, program: Program) => {
      // Live programs play the channel's live stream; the manifest is preferred
      // over any static URL because it points at the native (MPD) stream.
      let url: string | null | undefined = program.is_live
        ? null
        : program.stream_url || program.stream;
      let error: string | undefined;
      // Only the channel's own live stream can be timeshifted, not a static program URL.
      const isLiveStream = !url;
      if (!url) ({ url, error } = await service.resolveLiveStreamUrl(channel));
      if (!url) {
        showToast(service.describeLiveError(error), 'warning');
        return;
      }
      const { drm, ok } = await loadDrm(channel);
      if (!ok) return;
      const timeshift = isLiveStream ? await timeshiftFor(channel, drm) : null;
      setPlayer({ url, title: program.title, subtitle: program.subtitle, drm, timeshift });
    },
    [service, showToast, loadDrm, timeshiftFor]
  );

  const playCatchup = useCallback(
    async (channel: Channel, program: Program) => {
      // The running programme is a restart (same route, scheduled end still ahead).
      const restart = isRestartEligible(program, channel);
      const url = restart
        ? await service.buildRestartStreamUrl(channel, program)
        : await service.buildCatchupStreamUrl(channel, program);
      if (!url) {
        showToast(
          restart
            ? 'Restart für diese Sendung nicht möglich'
            : 'Catchup für diese Sendung nicht mehr verfügbar',
          'warning'
        );
        return;
      }

      // HEAD pre-flight: no body download, backend still validates.
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 8000);

      try {
        const resp = await fetch(url, {
          method: 'HEAD',
          credentials: 'omit',
          signal: controller.signal,
        });
        if (!resp.ok) {
          let errText = '';
          try {
            errText = String((await resp.json())?.error || '');
          } catch {}
          showToast(describeCatchupError(errText), 'warning');
          return;
        }
        const { drm, ok } = await loadDrm(channel);
        if (!ok) return;
        // Encrypted channel: play the unproxied stream with its license info. Catchup takes the event's
        // stream; a restart takes the begin= URL of the running programme (the channel's license info
        // is the same as for live).
        let playUrl = url;
        let playDrm = drm;
        if (drm && restart) {
          playUrl = (await service.resolveRestartDirectUrl(channel, program)) ?? url;
        } else if (drm) {
          const event = await service.resolveEventStream(channel, program);
          playUrl = event?.url ?? url;
          playDrm = event?.drm ?? drm;
        }
        if (restart) console.info('[restart] playing', playUrl);
        setPlayer({
          url: playUrl,
          title: program.title,
          subtitle: `${restart ? 'Restart' : 'Catchup'} · ${program.start_time_local}`,
          drm: playDrm,
          startAtWindowStart: restart,
        });
      } catch {
        showToast(
          timedOut ? 'Catchup-Anfrage hat zu lange gedauert' : 'Catchup-Verbindung fehlgeschlagen',
          'error'
        );
      } finally {
        clearTimeout(timer);
      }
    },
    [service, showToast, loadDrm]
  );

  const download = useCallback(
    async (channel: Channel, program: Program) => {
      const start = new Date(program.start_time);
      const end = new Date(program.end_time);
      const filename = `${channel.display_name}_${program.title}`.replace(
        /[^A-Za-z0-9._-]+/g,
        '_'
      );
      const params = new URLSearchParams({
        provider: channel.provider || '',
        channel: String(channel.id),
        start: String(Math.floor(start.getTime() / 1000)),
        end: String(Math.floor(end.getTime() / 1000)),
        filename,
      });
      const dlUrl = apiUrl(`/api/proxy/catchup/download?${params}`);
      try {
        const head = await fetch(dlUrl, { method: 'HEAD' });
        if (!head.ok) {
          showToast(
            head.status === 503
              ? 'Download für diesen Kanal nicht verfügbar'
              : head.status === 400
              ? 'Ungültige Download-Anfrage'
              : 'Download nicht verfügbar',
            'warning'
          );
          return;
        }
        if (isNative()) {
          // A WebView cannot save a navigation as a file: Android's DownloadManager does.
          await downloadNative(dlUrl, `${filename}.ts`);
          showToast('Download gestartet (siehe Benachrichtigung)', 'success');
        } else {
          window.location.href = dlUrl;
        }
      } catch {
        showToast('Download-Verbindung fehlgeschlagen', 'error');
      }
    },
    [showToast]
  );

  return { player, closePlayer, playChannel, playProgram, playCatchup, download };
}
