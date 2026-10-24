import { reachOf, type ReachKind } from '@shared/reach';
import type { LeadChannel } from '@shared/domain';
import { Badge } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';

export const reachLabel = (kind: ReachKind): string => ru.leads.reach[kind] ?? kind;

/**
 * The lead's channel as it really is: a lead filed under "other" that only has a phone number shows
 * "Телефон", and "+N" counts the other ways to reach it (hover for the list).
 */
export function ChannelBadge({ lead }: { lead: { channel: LeadChannel; url: string; contact: string } }) {
  const ways = reachOf(lead.url, lead.contact);
  const own: ReachKind | undefined = lead.channel === 'other' ? ways[0] : (lead.channel as ReachKind);
  const label = lead.channel === 'other' && own ? reachLabel(own) : ru.enums.leadChannel[lead.channel];
  const rest = ways.filter((k) => k !== own);
  return (
    <span title={ways.length ? ways.map(reachLabel).join(' · ') : undefined}>
      <Badge>{label}</Badge>
      {rest.length > 0 && <span className="dim mono"> +{rest.length}</span>}
    </span>
  );
}
