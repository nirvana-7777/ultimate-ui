import { useState } from 'react';
import type { TvProvider } from '../data';
import { TvImage } from './TvImage';

/** The provider's logo; if it cannot be loaded nothing is drawn (the name stands next to it or replaces it). */
export function ProviderLogo({ provider, className }: { provider: TvProvider; className: string }) {
  const [failed, setFailed] = useState(false);
  if (!provider.logo || failed) return null;
  return <TvImage url={provider.logo} widthRem={6} minPx={96} cache className={className} onFail={() => setFailed(true)} />;
}

/** Logo as tall as the text; without a (loadable) logo the provider's name stands there. */
export function ProviderMark({ provider, id }: { provider?: TvProvider; id: string }) {
  const [failed, setFailed] = useState(false);
  const name = provider?.label ?? id;
  return provider?.logo && !failed ? (
    <TvImage key={provider.logo} url={provider.logo} widthRem={4} minPx={64} cache alt={name} className="tv-bm__logo" onFail={() => setFailed(true)} />
  ) : (
    <>{name}</>
  );
}
