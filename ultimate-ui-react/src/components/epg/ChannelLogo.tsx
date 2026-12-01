import { useState } from 'react';
import { useCachedImage } from '@/lib/imageCache';

export function ChannelLogo({
  name,
  url,
  size = 36,
}: {
  name: string;
  url?: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const src = useCachedImage(url);
  return (
    <span className="ch-logo" style={{ width: size, height: size }}>
      {url && !failed ? (
        src && <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <span className="ch-logo-fallback">{name.substring(0, 2).toUpperCase()}</span>
      )}
    </span>
  );
}
