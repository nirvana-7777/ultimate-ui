import { useState } from 'react';
import { useCachedImage } from '@/lib/imageCache';
import { sizedImageUrl } from '@/lib/imageUrl';

/** Device pixels per rem (1 rem = 1/120 of the screen width, times the display density). */
export function pxPerRem(): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return rem * (window.devicePixelRatio || 1);
}

/** The URL TvImage asks for first. Preloading uses it too, so the browser's cache is hit. */
export function imageSrc(url: string, widthRem: number, minPx = 0): string {
  return sizedImageUrl(url, Math.max(widthRem * pxPerRem(), minPx));
}

interface Props {
  url: string;
  /** Width the image is drawn at (rem); the provider is asked for exactly that many device pixels. */
  widthRem: number;
  /** Never ask the provider for fewer device pixels than this (larger source, scaled down by the browser). */
  minPx?: number;
  className?: string;
  alt?: string;
  /** Keep the image on the device (channel logos): shown from there, refreshed silently. */
  cache?: boolean;
  /** Neither the scaled nor the original URL could be loaded. */
  onFail?: () => void;
  /** The picture arrived (its natural size is known). */
  onLoad?: (img: HTMLImageElement) => void;
}

/**
 * Image that asks the provider for the size it is drawn at (see sizedImageUrl), falls
 * back to the original URL if the scaled one fails, and reports a final failure.
 * Key it by URL: it keeps no state across different images.
 */
export function TvImage({ url, widthRem, minPx = 0, className, alt = '', cache = false, onFail, onLoad }: Props) {
  const [original, setOriginal] = useState(false);
  const src = original ? url : imageSrc(url, widthRem, minPx);
  const cached = useCachedImage(cache ? src : undefined);
  const shown = cache ? cached : src;
  if (!shown) return null;
  return (
    <img
      className={className}
      src={shown}
      alt={alt}
      decoding="async"
      // Like the web views: some image CDNs refuse requests that carry the app's origin as referrer.
      referrerPolicy="no-referrer"
      onLoad={onLoad ? (e) => onLoad(e.currentTarget) : undefined}
      onError={() => {
        if (!original && src !== url) setOriginal(true);
        else onFail?.();
      }}
    />
  );
}
