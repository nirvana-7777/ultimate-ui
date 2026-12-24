import { useState } from 'react';
import { useRemote } from '../remote';
import { clamp } from '../format';

export type ResumeChoice = 'restart' | 'favorite' | 'remove';

/** Long OK on a started title: start over, favourite (VOD tree only), or take it out of the list. (Short OK just continues.) */
export function ResumeDialog({
  title,
  detail,
  favorite,
  onChoose,
  onClose,
}: {
  title: string;
  detail?: string;
  /** Is it a favourite now? Left out where favourites cannot be changed. */
  favorite?: boolean;
  onChoose(c: ResumeChoice): void;
  onClose(): void;
}) {
  const [sel, setSel] = useState(0);
  const order: ResumeChoice[] = favorite === undefined ? ['restart', 'remove'] : ['restart', 'favorite', 'remove'];
  const labels: Record<ResumeChoice, string> = {
    restart: 'Von vorn',
    favorite: favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen',
    remove: 'Aus Bookmarks entfernen',
  };
  useRemote((e) => {
    if (e.key === 'up') setSel((s) => clamp(s - 1, 0, order.length - 1));
    else if (e.key === 'down') setSel((s) => clamp(s + 1, 0, order.length - 1));
    else if (e.key === 'ok') onChoose(order[sel]);
    else if (e.key === 'back' || e.key === 'left') onClose();
    return true;
  }, { holds: ['left'] });
  return (
    <div className="tv-menu" role="dialog" aria-label={title}>
      <div className="tv-menu__card">
        <h2>{title}</h2>
        {detail && <p>{detail}</p>}
        {order.map((c, i) => (
          <div key={c} className={`tv-menu__item tv-menu__item--row ${i === sel ? 'is-selected' : ''}`}>
            <span>{labels[c]}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
