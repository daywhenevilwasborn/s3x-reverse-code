import { Empty, Modal } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { useQuery } from '@renderer/lib/use-query';
import { bidsContract, type BidOutcomeRow } from '@modules/bids/contract';
import { leadsContract, type OutcomeRow } from './contract';

const leads = api(leadsContract);
const bids = api(bidsContract);

function Table({ title, rows }: { title: string; rows: OutcomeRow[] }) {
  const z = ru.leads.outcomes;
  if (rows.length === 0) return null;
  return (
    <div className="stack stack--tight">
      <div className="dim mono">&gt; {title}</div>
      <table className="table">
        <thead>
          <tr>
            <th />
            <th style={{ width: 90 }}>{z.sent}</th>
            <th style={{ width: 110 }}>{z.answered}</th>
            <th style={{ width: 90 }}>%</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 12).map((r) => (
            <tr key={r.key}>
              <td>{r.key}</td>
              <td className="mono">{r.sent}</td>
              <td className="mono">{r.answered}</td>
              <td className="mono dim">{r.sent > 0 ? Math.round((r.answered / r.sent) * 100) : 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BidTable({ title, rows, label }: { title: string; rows: BidOutcomeRow[]; label?: (key: string) => string }) {
  const z = ru.leads.outcomes;
  if (rows.length === 0) return null;
  return (
    <div className="stack stack--tight">
      <div className="dim mono">&gt; {title}</div>
      <table className="table">
        <thead>
          <tr>
            <th />
            <th style={{ width: 110 }}>{z.bidsSent}</th>
            <th style={{ width: 110 }}>{z.bidsReplied}</th>
            <th style={{ width: 110 }}>{z.bidsChosen}</th>
            <th style={{ width: 90 }}>{z.bidsLost}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{label ? label(r.key) : r.key}</td>
              <td className="mono">{r.sent}</td>
              <td className="mono">{r.replied}</td>
              <td className="mono">{r.chosen}</td>
              <td className="mono dim">{r.lost}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What the outreach has produced: with a handful of sends the numbers say little, but this is where it starts to show what works. */
export function OutcomesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const z = ru.leads.outcomes;
  const data = useQuery(() => leads.outcomes(), [open], ['leads']);
  const o = data.data;
  const offers = useQuery(() => bids.outcomes(), [open], ['bids']).data;
  const max = Math.max(1, ...(o?.perDay ?? []).map((d) => d.sent));
  return (
    <Modal open={open} wide title={z.title} onClose={onClose}>
      {!o && <Empty>{ru.common.loading}</Empty>}
      {o && o.totals.sent === 0 && (!offers || offers.totals.sent === 0) && <Empty>{z.empty}</Empty>}
      {o && o.totals.sent > 0 && (
        <div className="stack">
          <div className="mono">
            &gt; {z.total(o.totals.sent, o.totals.answered)}
            {o.totals.sent < 50 ? <span className="dim"> · {z.fewHint}</span> : null}
          </div>
          <div className="row" style={{ alignItems: 'flex-end', gap: 3, height: 48 }} title={z.perDay}>
            {o.perDay.map((d) => (
              <div key={d.day} title={`${d.day}: ${d.sent}`} style={{ flex: 1, height: `${Math.max(2, (d.sent / max) * 100)}%`, background: d.sent ? 'var(--chrome, #c9ced6)' : 'var(--hair-color, #222)' }} />
            ))}
          </div>
          <Table title={z.byReason} rows={o.byReason} />
          <Table title={z.byNiche} rows={o.byNiche} />
          <Table title={z.byCity} rows={o.byCity} />
          <Table title={z.byChannel} rows={o.byChannel} />
          <Table title={z.byTemplate} rows={o.byTemplate} />
        </div>
      )}
      {offers && offers.totals.sent > 0 && (
        <div className="stack" style={{ marginTop: 16 }}>
          <div className="mono">
            &gt; {z.bidsTitle}: {z.bidsTotal(offers.totals.sent, offers.totals.replied, offers.totals.chosen, offers.totals.lost, offers.totals.waiting)}
            {offers.totals.sent < 20 ? <span className="dim"> · {z.fewHint}</span> : null}
          </div>
          <BidTable title={z.bidsByKind} rows={offers.byKind} label={(k) => z.kinds[k] ?? k} />
          <BidTable title={z.bidsByPrice} rows={offers.byPrice} />
          <BidTable title={z.bidsByPlatform} rows={offers.byPlatform} />
          <BidTable title={z.bidsByCompetition} rows={offers.byCompetition} />
          <BidTable title={z.bidsBySpeed} rows={offers.bySpeed} />
          {offers.insights.length > 0 && (
            <div className="stack stack--tight">
              <div className="dim mono">&gt; {z.bidsInsights}</div>
              {offers.insights.map((t) => (
                <div key={t} style={{ maxWidth: 720 }}>
                  {t}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
