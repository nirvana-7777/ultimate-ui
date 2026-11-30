import type { Channel } from '@/lib/types';

export interface TvChannel extends Channel {
  /** provider|id: unique across providers. */
  uid: string;
  /** Channel number as shown and typed on the remote. */
  number: number;
}

export interface TvGroup {
  id: string;
  label: string;
  channels: TvChannel[];
}

export const GROUP_FAVORITES = 'favorites';
export const GROUP_RECENT = 'recent';
export const GROUP_ALL = 'all';
