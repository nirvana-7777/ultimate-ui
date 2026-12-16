import { useState } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';
import { clock } from '@/lib/bookmarks';

export type ResumeChoice = 'resume' | 'restart' | 'remove';

const ORDER: ResumeChoice[] = ['resume', 'restart', 'remove'];

/** OK on a started title: continue, start over, or take it out of the list. */
export function ResumeDialog({
  title,
  position,
  onChoose,
  onClose,
}: {
  title: string;
  position: number;
  onChoose(c: ResumeChoice): void;
  onClose(): void;
}) {
  const [sel, setSel] = useState(0);
  const labels: Record<ResumeChoice, string> = {
    resume: `Weiterschauen ab ${clock(position)}`,
    restart: 'Von vorn',
    remove: 'Aus Bookmarks entfernen',
  };
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, ORDER.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, ORDER.length - 1));
    else if (e.key === 'ok') onChoose(ORDER[sel]);
    else if (e.key === 'playPause') onChoose('resume');
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  });
  return (
    <div className="tv-menu" role="dialog" aria-label={title}>
      <div className="tv-menu__card">
        <h2>{title}</h2>
        {ORDER.map((c, i) => (
          <div key={c} className={`tv-menu__item tv-menu__item--row ${i === sel ? 'is-selected' : ''}`}>
            <span>{labels[c]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
