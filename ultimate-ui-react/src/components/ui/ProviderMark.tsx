import { memo, useState } from 'react';
import { useCachedImage } from '@/lib/imageCache';
import type { ProviderInfo } from '@/lib/providerInfo';

interface Props {
  provider: ProviderInfo;
  /** Name next to the logo (filters, headings). Without it the logo stands alone. */
  withName?: boolean;
}

/**
 * The provider's logo, as tall as the surrounding text. Without a (loadable) logo the
 * provider's name is shown instead, so the provider is always recognisable.
 */
export const ProviderMark = memo(function ProviderMark({ provider, withName = false }: Props) {
  const [failed, setFailed] = useState(false);
  const src = useCachedImage(provider.logo && !failed ? provider.logo : undefined);
  const hasLogo = !!provider.logo && !failed;

  if (!hasLogo) return <span className="provider-name">{provider.label}</span>;

  return (
    <span className="provider-mark" title={provider.label}>
      {src && (
        <img
          className="provider-logo"
          src={src}
          alt={withName ? '' : provider.label}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      )}
      {withName && <span className="provider-name">{provider.label}</span>}
    </span>
  );
});
