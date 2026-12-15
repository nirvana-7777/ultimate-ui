import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/lib/toast';
import type { Channel, Program } from '@/lib/types';
import {
  localRecordingsEnabled,
  planLocalTimer,
  recordingBackend,
  type LocalPlan,
} from '@/services/recordingsService';
import {
  TA,
  typeHas,
  typesForSingleEvent,
  type RecordingSource,
  type TimerDraft,
  type TimerItem,
  type TimerTypeInfo,
} from '@/lib/recordings';

interface Props {
  /** Open when both are set. */
  channel: Channel | null;
  program: Program | null;
  /** When set, the dialog updates this existing timer instead of creating one. */
  timer?: TimerItem | null;
  timezone: string;
  onClose: () => void;
  /** Called after a timer was created or updated. */
  onSaved?: () => void;
}

const clamp = (v: string, min: number, max: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
};

/** Number field that lets you type freely ("0" then "10" gives 10, not 010) and normalises on blur. */
function MinutesInput({ value, max, onChange }: { value: number; max: number; onChange: (n: number) => void }) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => {
    setTxt((t) => (Number(t || 0) === value ? t : String(value)));
  }, [value]);
  return (
    <input
      className="vod-select"
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={txt}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
        setTxt(digits);
        onChange(clamp(digits || '0', 0, max));
      }}
      onBlur={() => setTxt(String(value))}
    />
  );
}

const TARGET_KEY = 'ultimate.recording.target';

/** Where to record when both are possible: last choice, otherwise local (ultimate-recording). */
function preferredTarget(localOn: boolean): RecordingSource {
  if (!localOn) return 'cloud';
  try {
    return localStorage.getItem(TARGET_KEY) === 'cloud' ? 'cloud' : 'local';
  } catch {
    return 'local';
  }
}

/** Absolute times only: the service's own wording counts minutes from "now", which reads oddly in a form. */
function planText(plan: LocalPlan, end: Date, timezone: string): string {
  const at = fmtTime(plan.readyAt, timezone);
  if (plan.mode === 'live') {
    const why = plan.reason.startsWith('Live, weil') ? plan.reason : 'Live';
    return `${why} · Aufnahme ab ${at}`;
  }
  const delay = Math.max(0, Math.round((plan.readyAt.getTime() - end.getTime()) / 60_000));
  return `Catchup · wird ab ${at} geholt (${delay} min nach Sendungsende)`;
}

const fmtTime = (d: Date, timezone: string) =>
  d.toLocaleString('de-DE', { timeZone: timezone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/** "Record this EPG event": the provider's cloud (timer types of the provider) or the local service (auto/catchup/live). */
export function TimerDialog({ channel, program, timer, timezone, onClose, onSaved }: Props) {
  const { showToast } = useToast();
  const open = !!channel && !!program;
  const provider = channel?.provider ?? '';
  const localOn = useMemo(() => localRecordingsEnabled(), []);
  const [chosen, setChosen] = useState<RecordingSource>(() => preferredTarget(localOn));
  // Editing an existing timer keeps its source; a new one follows the choice.
  const target: RecordingSource = timer ? timer.source : chosen;
  const backend = recordingBackend(target);
  const [plan, setPlan] = useState<LocalPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [types, setTypes] = useState<TimerTypeInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [typeId, setTypeId] = useState<number | null>(null);
  const [marginStart, setMarginStart] = useState(0);
  const [marginEnd, setMarginEnd] = useState(0);
  const [priority, setPriority] = useState(50);
  const [lifetime, setLifetime] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setTypes(null);
    setLoadError(null);
    setSaveError(null);
    setTypeId(null);
    if (!open || !provider) return;
    const c = new AbortController();
    backend
      .timerTypes(provider, { signal: c.signal })
      .then((all) => {
        const list = target === 'local' ? all : typesForSingleEvent(all, !!program?.epg_event_id);
        setTypes(list);
        const wanted = timer?.localMode && list.find((t) => t.mode === timer.localMode);
        if (wanted) setTypeId(wanted.id);
      })
      .catch((e) => {
        if ((e as any)?.name !== 'AbortError') setLoadError((e as Error).message);
      });
    return () => c.abort();
  }, [open, provider, program, backend, target]);

  const type = useMemo(
    () => types?.find((t) => t.id === typeId) ?? types?.[0] ?? null,
    [types, typeId]
  );

  // Pre-fill the form from the type's defaults whenever the type changes.
  useEffect(() => {
    if (!type) return;
    setPriority(type.priorityDefault);
    setLifetime(type.lifetimeDefault);
    setMarginStart(timer?.marginStart ?? 0);
    setMarginEnd(timer?.marginEnd ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, timer?.key]);

  const makeDraft = (): TimerDraft | null =>
    !channel || !program || !type
      ? null
      : {
          type,
          title: program.title,
          channelId: channel.id,
          channelName: channel.display_name,
          start: new Date(program.start_time),
          end: new Date(program.end_time),
          epgEventId: program.epg_event_id,
          epgUid: program.ultimate_epg_id,
          marginStart,
          marginEnd,
          priority,
          lifetime,
          catchupEnabled: channel.catchup ? channel.catchup.enabled !== false : undefined,
          catchupHours: channel.catchup?.hours || undefined,
          thumbnail: program.image_url || program.icon_url || program.thumbnail_url || undefined,
        };

  // Local target: ask the service what it would do (mode, reason, times) before anything is created.
  useEffect(() => {
    setPlanError(null);
    if (!open || target !== 'local' || !type || !provider) {
      setPlan(null);
      return;
    }
    const draft = makeDraft();
    if (!draft) return;
    const c = new AbortController();
    const t = setTimeout(() => {
      planLocalTimer(provider, draft, { signal: c.signal })
        .then((p) => !c.signal.aborted && setPlan(p))
        .catch((e) => {
          if ((e as any)?.name !== 'AbortError') {
            setPlan(null);
            setPlanError((e as Error).message);
          }
        });
    }, 300);
    return () => {
      clearTimeout(t);
      c.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target, type, provider, marginStart, marginEnd, program, channel]);

  const when = useMemo(() => {
    if (!program) return '';
    const f = (iso: string, o: Intl.DateTimeFormatOptions) =>
      new Date(iso).toLocaleString('de-DE', { timeZone: timezone, ...o });
    return `${f(program.start_time, { weekday: 'short', day: '2-digit', month: '2-digit' })}, ${f(
      program.start_time,
      { hour: '2-digit', minute: '2-digit' }
    )} – ${f(program.end_time, { hour: '2-digit', minute: '2-digit' })}`;
  }, [program, timezone]);

  const submit = async () => {
    if (!channel || !program || !type || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const draft = makeDraft();
      if (!draft) return;
      if (timer) await backend.updateTimer(timer, draft);
      else await backend.createTimer(provider, draft);
      if (!timer && localOn) {
        try {
          localStorage.setItem(TARGET_KEY, target);
        } catch {
          /* private mode: the choice is just not remembered */
        }
      }
      showToast(`Timer für „${program.title}“ ${timer ? 'aktualisiert' : 'angelegt'}`, 'success');
      onSaved?.();
      onClose();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const loading = open && !types && !loadError;
  const noType = !!types && types.length === 0;

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} maxWidth={520}>
      {channel && program && (
        <>
          <div className="modal-header">
            <h3>{timer ? '✎ Timer ändern' : '⏺ Aufnahme planen'}</h3>
            <button className="modal-close" onClick={onClose} aria-label="Schließen" disabled={saving}>
              ×
            </button>
          </div>
          <div className="modal-body">
            <div className="modal-body-content timer-dialog">
              <div className="timer-summary">
                <strong>{program.title}</strong>
                <span>
                  {channel.display_name} · {when}
                </span>
                <span className="muted">Provider: {provider || '—'}</span>
              </div>

              {!program.epg_event_id && (
                <p className="muted">
                  Für diese Sendung liefert der EPG keine Event-ID; der Timer wird nach Start- und Endzeit angelegt.
                </p>
              )}
              {loading && <p className="muted">Timer-Typen werden geladen…</p>}
              {loadError && (
                <p className="vod-error">Timer-Typen konnten nicht geladen werden: {loadError}</p>
              )}
              {noType && (
                <p className="vod-error">
                  Dieser Provider bietet keinen Timer-Typ für einzelne Sendungen an.
                </p>
              )}

              {localOn && !timer && (
                <div className="timer-fields">
                  <label>
                    Aufnehmen bei
                    <select className="vod-select" value={chosen} onChange={(e) => setChosen(e.target.value as RecordingSource)}>
                      <option value="local">Lokal (ultimate-recording)</option>
                      <option value="cloud">Provider-Cloud</option>
                    </select>
                  </label>
                </div>
              )}

              {type && (
                <div className="timer-fields">
                  {types!.length > 1 && (
                    <label>
                      Typ
                      <select className="vod-select" value={type.id} onChange={(e) => setTypeId(Number(e.target.value))}>
                        {types!.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.description || `Typ ${t.id}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {typeHas(type, TA.SUPPORTS_PADDING) && (
                    <div className="timer-pair">
                      <label>
                        Vorlauf (min)
                        <MinutesInput value={marginStart} max={240} onChange={setMarginStart} />
                      </label>
                      <label>
                        Nachlauf (min)
                        <MinutesInput value={marginEnd} max={240} onChange={setMarginEnd} />
                      </label>
                    </div>
                  )}
                  {target === 'local' && typeHas(type, TA.SUPPORTS_PADDING) && (
                    <p className="muted">Vor- und Nachlauf gelten nur, wenn live aufgenommen wird.</p>
                  )}

                  {typeHas(type, TA.SUPPORTS_PRIORITIES) && (
                    <label>
                      Priorität
                      {type.priorityOptions.length ? (
                        <select className="vod-select" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
                          {type.priorityOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.description || o.value}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="vod-select"
                          type="number"
                          value={priority}
                          onChange={(e) => setPriority(clamp(e.target.value, 0, 100))}
                        />
                      )}
                    </label>
                  )}

                  {typeHas(type, TA.SUPPORTS_LIFETIMES) && (
                    <label>
                      Aufbewahren
                      {type.lifetimeOptions.length ? (
                        <select className="vod-select" value={lifetime} onChange={(e) => setLifetime(Number(e.target.value))}>
                          {type.lifetimeOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.description || `${o.value} Tage`}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="vod-select"
                          type="number"
                          min={0}
                          value={lifetime}
                          onChange={(e) => setLifetime(clamp(e.target.value, 0, 3650))}
                          title="Tage, 0 = unbegrenzt"
                        />
                      )}
                    </label>
                  )}
                </div>
              )}

              {target === 'local' && (
                <div className="timer-plan" aria-live="polite">
                  {plan ? (
                    <p className="muted">{planText(plan, new Date(program.end_time), timezone)}</p>
                  ) : planError ? null : (
                    <p className="muted">Planung wird geprüft…</p>
                  )}
                  {planError && <p className="vod-error">{planError}</p>}
                </div>
              )}
              {saveError && <p className="vod-error">{saveError}</p>}

              <div className="modal-actions">
                <button className="btn-play" onClick={submit} disabled={!type || saving || (target === 'local' && !!planError)}>
                  {saving ? 'Wird gespeichert…' : timer ? '✎ Update Timer' : '⏺ Timer anlegen'}
                </button>
                <button className="btn-reminder" onClick={onClose} disabled={saving}>
                  Abbrechen
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}
