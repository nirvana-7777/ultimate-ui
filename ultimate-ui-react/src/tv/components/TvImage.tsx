import { useState } from 'react';
import { sizedImageUrl } from '@/lib/imageUrl';

/** Device pixels per rem (1 rem = 1/120 of the screen width, times the display density). */
export function pxPerRem(): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return rem * (window.devicePixelRatio || 1);
}

interface Props {
  url: string;
  /** Width the image is drawn at (rem); the provider is asked for exactly that many device pixels. */
  widthRem: number;
  className?: string;
  alt?: string;
  /** Neither the scaled nor the original URL could be loaded. */
  onFail?: () => void;
}

/**
 * Image that asks the provider for the size it is drawn at (see sizedImageUrl), falls
 * back to the original URL if the scaled one fails, and reports a final failure.
 * Key it by URL: it keeps no state across different images.
 */
export function TvImage({ url, widthRem, className, alt = '', onFail }: Props) {
  const [original, setOriginal] = useState(false);
  const src = original ? url : sizedImageUrl(url, widthRem * pxPerRem());
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      decoding="async"
      onError={() => {
        if (!original && src !== url) setOriginal(true);
        else onFail?.();
      }}
    />
  );
}
