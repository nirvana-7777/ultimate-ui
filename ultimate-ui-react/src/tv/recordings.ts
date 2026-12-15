import { useCallback, useRef } from 'react';
import { useProviderTimers } from '@/hooks/useProviderTimers';
import { LOCAL_TIMER_TYPES, findTimerForProgram, typesForSingleEvent, type TimerDraft } from '@/lib/recordings';
import type { Program } from '@/lib/types';
import { cloudRecordings, localRecordings, localRecordingsEnabled, recordingBackend } from '@/services/recordingsService';
import type { TvChannel } from './types';

/** Where a recording was planned; the remote has no dialog, so the answer goes into the notice. */
export type RecordingTarget = 'local' | 'cloud';

const LOCAL_PADDING = { marginStart: 2, marginEnd: 5 }; // minutes, like the service's defaults; only live captures use them

/**
 * Plans a one-shot recording of an EPG event. With ultimate-recording configured it records locally
 * first (mode "Automatisch": catchup, otherwise live); if the service refuses (protected stream,
 * capture conflict, ...) the provider's cloud is tried, and only if that is not possible either does the
 * local reason reach the viewer. Without the service this is the provider's cloud timer as before.
 */
export async function scheduleRecording(channel: TvChannel, program: Program): Promise<RecordingTarget> {
  const provider = channel.provider;
  if (!provider) throw new Error('Kanal ohne Provider: Aufnahme nicht möglich');
  const base = {
    title: program.title,
    channelId: channel.id,
    channelName: channel.display_name,
    start: new Date(program.start_time),
    end: new Date(program.end_time),
    epgEventId: program.epg_event_id,
    epgUid: program.ultimate_epg_id,
    catchupHours: channel.catchup?.hours || undefined, // the service must plan with the channel's real window
    priority: 0,
    lifetime: 0,
  };

  let localError: unknown = null;
  if (localRecordingsEnabled()) {
    try {
      const draft: TimerDraft = { ...base, type: LOCAL_TIMER_TYPES[0], ...LOCAL_PADDING };
      await localRecordings.createTimer(provider, draft);
      return 'local';
    } catch (e) {
      localError = e;
    }
  }

  try {
    const types = typesForSingleEvent(await cloudRecordings.timerTypes(provider), !!program.epg_event_id);
    const type = types[0];
    if (!type) throw new Error('Dieser Provider unterstützt keine Aufnahmen');
    await cloudRecordings.createTimer(provider, {
      ...base,
      type,
      marginStart: 0,
      marginEnd: 0,
      priority: type.priorityDefault,
      lifetime: type.lifetimeDefault,
    });
    return 'cloud';
  } catch (e) {
    throw localError ?? e; // the local refusal explains more than "provider has no recordings"
  }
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
          const target = await scheduleRecording(channel, program);
          onNotice(`Aufnahme „${program.title}“ ${target === 'local' ? 'lokal ' : ''}geplant`);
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
