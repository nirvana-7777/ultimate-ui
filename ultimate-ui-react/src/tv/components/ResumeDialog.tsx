import { useState } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';

export type ResumeChoice = 'restart' | 'remove';

const ORDER: ResumeChoice[] = ['restart', 'remove'];
const LABELS: Record<ResumeChoice, string> = { restart: 'Von vorn', remove: 'Aus Bookmarks entfernen' };

/** Long OK on a started title: start over, or take it out of the list. (Short OK just continues.) */
export function ResumeDialog({
  title,
  detail,
  onChoose,
  onClose,
}: {
  title: string;
  detail?: string;
  onChoose(c: ResumeChoice): void;
  onClose(): void;
}) {
  const [sel, setSel] = useState(0);
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, ORDER.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, ORDER.length - 1));
    else if (e.key === 'ok') onChoose(ORDER[sel]);
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  });
  return (
    <div className="tv-menu" role="dialog" aria-label={title}>
      <div className="tv-menu__card">
        <h2>{title}</h2>
        {detail && <p>{detail}</p>}
        {ORDER.map((c, i) => (
          <div key={c} className={`tv-menu__item tv-menu__item--row ${i === sel ? 'is-selected' : ''}`}>
            <span>{LABELS[c]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
