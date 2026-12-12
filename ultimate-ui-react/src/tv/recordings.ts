import { useCallback, useRef } from 'react';
import { useProviderTimers } from '@/hooks/useProviderTimers';
import { findTimerForProgram, typesForSingleEvent } from '@/lib/recordings';
import type { Program } from '@/lib/types';
import { cloudRecordings, recordingBackend } from '@/services/recordingsService';
import type { TvChannel } from './types';

/** Plans a one-shot recording of an EPG event (same timer types and defaults as the web dialog, no padding). */
export async function scheduleRecording(channel: TvChannel, program: Program): Promise<void> {
  const provider = channel.provider;
  if (!provider) throw new Error('Kanal ohne Provider: Aufnahme nicht möglich');
  const types = typesForSingleEvent(await cloudRecordings.timerTypes(provider), !!program.epg_event_id);
  const type = types[0];
  if (!type) throw new Error('Dieser Provider unterstützt keine Aufnahmen');
  await cloudRecordings.createTimer(provider, {
    type,
    title: program.title,
    channelId: channel.id,
    channelName: channel.display_name,
    start: new Date(program.start_time),
    end: new Date(program.end_time),
    epgEventId: program.epg_event_id,
    epgUid: program.ultimate_epg_id,
    marginStart: 0,
    marginEnd: 0,
    priority: type.priorityDefault,
    lifetime: type.lifetimeDefault,
  });
}

/**
 * Record / cancel for the programmes of one provider: which programme already has a timer,
 * and one action that plans a recording or deletes the existing timer.
 */
export function useRecordActions(provider: string | null | undefined, onNotice: (message: string) => void) {
  const { timers, remove, reload } = useProviderTimers(provider ?? null);
  const busy = useRef(false);

  const timerFor = useCallback((program: Program) => findTimerForProgram(timers, program), [timers]);

  const toggle = useCallback(
    async (channel: TvChannel, program: Program) => {
      if (busy.current) return;
      busy.current = true;
      try {
        const existing = findTimerForProgram(timers, program);
        if (existing) {
          await recordingBackend(existing.source).deleteTimer(existing);
          remove(existing.key);
          onNotice(`Aufnahme „${program.title}“ gelöscht`);
        } else {
          await scheduleRecording(channel, program);
          onNotice(`Aufnahme „${program.title}“ geplant`);
          reload();
        }
      } catch (e) {
        onNotice(e instanceof Error && e.message ? e.message : 'Aufnahme nicht möglich');
      } finally {
        busy.current = false;
      }
    },
    [timers, remove, reload, onNotice]
  );

  return { timerFor, toggle };
}
