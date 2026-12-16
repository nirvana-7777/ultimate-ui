import { memo, useState } from 'react';
import { accessInfo, formatDuration } from '@/lib/vod';
import type { VodItem } from '@/lib/vod';
import { useProgress } from '@/lib/bookmarks';
import { ProgressLine } from './ProgressLine';

export const AccessBadge = ({ access, price, tier }: { access?: string; price?: string; tier?: string }) => {
  const info = accessInfo(access);
  if (!info) return null;
  return (
    <span className={`vod-badge vod-badge-${info.tone}`}>
      {info.label}
      {price && info.tone === 'paid' ? ` · ${price}` : ''}
      {tier && info.tone === 'sub' ? ` · ${tier}` : ''}
    </span>
  );
};

export const VodCard = memo(function VodCard({
  item,
  onOpen,
}: {
  item: VodItem;
  onOpen: (i: VodItem) => void;
}) {
  const [broken, setBroken] = useState(false);
  // Landscape pictures (16:9 stills) are shown whole over a blurred copy instead of being cropped to a strip.
  const [landscape, setLandscape] = useState(false);
  const progress = useProgress(item.providers, item.id);
  const sub = [
    item.year,
    item.kind === 'movie' ? formatDuration(item.durationSeconds) : item.seasons ? `${item.seasons} Staffeln` : 'Serie',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <button className="vod-card" onClick={() => onOpen(item)} title={item.title}>
      <span className="vod-poster">
        {item.poster && !broken ? (
          <>
            {landscape && (
              <span
                className="vod-poster-blur"
                style={{ backgroundImage: `url("${item.poster.replace(/"/g, '%22')}")` }}
              />
            )}
            <img
              className={landscape ? 'is-landscape' : undefined}
              src={item.poster}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onLoad={(e) => setLandscape(e.currentTarget.naturalWidth > e.currentTarget.naturalHeight * 1.1)}
              onError={() => setBroken(true)}
            />
          </>
        ) : (
          <span className="vod-poster-fallback" aria-hidden="true">
            {item.title.substring(0, 2).toUpperCase()}
          </span>
        )}
        <span className="vod-poster-badges">
          <AccessBadge access={item.access} price={item.price} />
        </span>
        <ProgressLine percent={progress} />
      </span>
      <span className="vod-card-title">{item.title}</span>
      <span className="vod-card-sub">{sub || '\u00a0'}</span>
    </button>
  );
});
