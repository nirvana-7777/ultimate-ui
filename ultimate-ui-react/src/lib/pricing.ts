/**
 * Paid / free as the Ultimate Backend marks it (Content.to_dict(): `Pricing.access_type`, plus the
 * derived IsFree / RequiresPayment / RequiresSubscription flags).
 *
 *   free      FREE, AVOD                       -> shown
 *   included  SVOD (part of the subscription)  -> shown
 *   unmarked  no pricing at all                -> shown (many providers never fill it in for lists)
 *   paid      TVOD_*, PPV_*, SVOD_PPV          -> costs extra, hidden unless the viewer switched it on
 *
 * Unknown is NOT treated as paid: the backend says "None = unknown, not free", and hiding everything
 * a provider did not mark would empty most lists.
 */
const NO_EXTRA_COST = new Set(['free', 'avod', 'svod']);

export function isPaidRaw(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const p = raw.Pricing ?? raw.pricing;
  const access = String(
    (typeof p?.access_type === 'string' ? p.access_type : raw.pricing_access_type) ?? ''
  )
    .trim()
    .toLowerCase();
  if (access) return !NO_EXTRA_COST.has(access);
  if (raw.IsFree === true) return false;
  return raw.RequiresPayment === true;
}
