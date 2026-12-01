import { useState } from 'react';
import { Badge, Button } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { notify } from '@renderer/store/ui';
import { leadsContract, type Lead } from './contract';
import { activityOf, THIN_WORDS } from './signals-shared';

const leads = api(leadsContract);
const t = ru.leads.seo;

/**
 * «Сигналы и SEO» on a lead (20.11.2026): the buying signals the site check reads by itself, and a deeper claude-seo
 * look on demand. Everything here is something the owner can check on the site in a few seconds.
 */
export function SeoPanel({ lead }: { lead: Lead }) {
  const report = useQuery(() => leads.seoReport({ id: lead.id }), [lead.id], ['leads']);
  const [busy, setBusy] = useState(false);
  const s = lead.signals;
  const run = async () => {
    setBusy(true);
    try {
      const r = await leads.seoAudit({ id: lead.id });
      notify(t.done(r.page.length, r.agent.length), 'ok');
      report.reload();
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const r = report.data;
  return (
    <div className="stack stack--tight seo-panel">
      <div className="row">
        <span className="caps dim grow">{t.title}</span>
        <Button small busy={busy} onClick={() => void run()} title={t.runHint}>
          {r ? t.again : t.run}
        </Button>
      </div>
      {s && s.words >= 0 && (activityOf(s).score > 0 || s.traffic === 'no') && (
        <div className="chips" title={t.activityHint}>
          {activityOf(s).score > 0 && <Badge tone="accent" title={t.activityHint}>{t.activity(activityOf(s).score)}</Badge>}
          {activityOf(s).why.map((w) => (
            <Badge key={w}>{w}</Badge>
          ))}
          {s.traffic === 'no' && <Badge tone="warn">{t.noTraffic}</Badge>}
        </div>
      )}
      {s ? (
        <div className="chips">
          {s.googleAds && <Badge tone="accent">{t.googleAds}</Badge>}
          {s.metaAds && <Badge tone="accent">{t.metaAds}</Badge>}
          {s.words < THIN_WORDS && <Badge tone="warn">{t.thin(s.words)}</Badge>}
          {s.aiBlocked.length > 0 && <Badge tone="warn" title={s.aiBlocked.join(', ')}>{t.aiBlocked(s.aiBlocked.length)}</Badge>}
          {s.schema.length === 0 ? <Badge tone="warn">{t.noSchema}</Badge> : <Badge title={s.schema.join(', ')}>{t.schema(s.schema.length)}</Badge>}
          {!s.h1 && s.words >= THIN_WORDS && <Badge tone="warn">{t.noH1}</Badge>}
          {s.agency && <Badge title={t.agencyHint}>{t.agency(s.agency)}</Badge>}
          {!s.googleAds && !s.metaAds && s.words >= THIN_WORDS && s.aiBlocked.length === 0 && s.schema.length > 0 && s.h1 && !s.agency && <span className="dim">{t.clean}</span>}
        </div>
      ) : (
        <span className="dim">{t.notYet}</span>
      )}
      {r && (
        <div className="seo-panel__report">
          <div className="dim mono">
            {t.reportHead(formatDateTime(r.at), r.checks)}
            {r.error ? ` · ${r.error}` : ''}
          </div>
          {r.agent.length > 0 && (
            <ul className="seo-panel__list">
              {r.agent.slice(0, 5).map((f) => (
                <li key={`a-${f.id}`} title={f.fix ?? ''}>
                  <span className="mono dim">{f.severity}</span> {t.forAi}: {f.text}
                </li>
              ))}
            </ul>
          )}
          {r.page.length > 0 && (
            <ul className="seo-panel__list">
              {r.page.slice(0, 6).map((f) => (
                <li key={`p-${f.id}`}>
                  <span className="mono dim">{f.severity}</span> {f.text}
                </li>
              ))}
            </ul>
          )}
          {r.page.length === 0 && r.agent.length === 0 && !r.error && <span className="dim">{t.allGood}</span>}
        </div>
      )}
    </div>
  );
}
