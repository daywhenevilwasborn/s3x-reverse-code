import { useMemo, useRef, useState } from 'react';
import { Badge, Button, Chip, Empty, Input, ScreenHeader, Toggle } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { useSwapIn } from '@renderer/lib/swap';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { qualityContract, type Finding, type QualityReport, type Rule, type RuleArea, type Severity } from './contract';

const quality = api(qualityContract);
const z = ru.quality;
const AREAS: RuleArea[] = ['seo', 'security', 'a11y', 'perf', 'code'];
const ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const TONE: Record<Severity, 'warn' | 'accent' | 'default'> = { high: 'warn', medium: 'accent', low: 'default' };

function RuleCard({ rule, items }: { rule: Rule; items?: Finding[] }) {
  const [open, setOpen] = useState(false);
  const total = items?.reduce((n, f) => n + f.count, 0) ?? 0;
  return (
    <div className="stack" style={{ gap: 6, padding: 'var(--space-3) 0', borderBottom: '1px solid var(--hair)' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <Badge tone={TONE[rule.severity]}>{z.severity[rule.severity]}</Badge>
        <Badge>{z.area[rule.area]}</Badge>
        <strong style={{ flex: 1 }}>{rule.title}</strong>
        {items && <span className="mono dim">{z.times(total) || '×1'}</span>}
      </div>
      {items && (
        <div className="mono dim" style={{ fontSize: 11 }}>
          {items.slice(0, 4).map((f) => (
            <div key={f.where + (f.snippet ?? '')}>
              {z.where}: {f.where} {z.times(f.count)} {f.snippet ? `· ${f.snippet}` : ''}
            </div>
          ))}
          {items.length > 4 && <div>… +{items.length - 4}</div>}
        </div>
      )}
      {open && (
        <div className="stack" style={{ gap: 6, maxWidth: 760 }}>
          <div>
            <span className="caps dim">{z.why}</span>
            <div>{rule.why}</div>
          </div>
          <div>
            <span className="caps dim">{z.fix}</span>
            <div>{rule.fix}</div>
          </div>
          {rule.example && (
            <div>
              <span className="caps dim">{z.example}</span>
              <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12 }}>
                {rule.example}
              </pre>
            </div>
          )}
          <a className="mono" href={rule.source} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
            {z.source} ↗
          </a>
        </div>
      )}
    </div>
  );
}

function ChangeBlock({ report, rules }: { report: QualityReport; rules: Map<string, Rule> }) {
  const c = report.change!;
  const delta = report.score - c.previousScore;
  const name = (id: string) => rules.get(id)?.title ?? id;
  return (
    <div className="stack" style={{ gap: 4, padding: 'var(--space-3)', border: '1px solid var(--hair)', maxWidth: 760 }}>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <Badge tone={delta > 0 ? 'ok' : delta < 0 ? 'warn' : 'default'}>{delta > 0 ? `+${delta}` : String(delta)}</Badge>
        <span className="mono dim">{z.changeTitle(c.previousAt.slice(0, 10), c.previousScore)}</span>
      </div>
      {c.fixed.length > 0 && (
        <div className="mono" style={{ fontSize: 12 }}>
          <span className="caps dim">{z.fixedLabel}</span>
          {c.fixed.map((id) => (
            <div key={id}>− {name(id)}</div>
          ))}
        </div>
      )}
      {c.added.length > 0 && (
        <div className="mono" style={{ fontSize: 12 }}>
          <span className="caps dim">{z.addedLabel}</span>
          {c.added.map((id) => (
            <div key={id}>+ {name(id)}</div>
          ))}
        </div>
      )}
      {c.fixed.length === 0 && c.added.length === 0 && <span className="mono dim">{z.sameSet}</span>}
    </div>
  );
}

function Report({ report, rules }: { report: QualityReport; rules: Map<string, Rule> }) {
  const [area, setArea] = useState<RuleArea | 'all'>('all');
  const byRule = useMemo(() => {
    const map = new Map<string, Finding[]>();
    for (const f of report.findings) map.set(f.ruleId, [...(map.get(f.ruleId) ?? []), f]);
    return [...map.entries()]
      .map(([id, items]) => ({ rule: rules.get(id), items }))
      .filter((x): x is { rule: Rule; items: Finding[] } => !!x.rule)
      .filter((x) => area === 'all' || x.rule.area === area)
      .sort((a, b) => ORDER[a.rule.severity] - ORDER[b.rule.severity] || b.items.length - a.items.length);
  }, [report, rules, area]);
  const exportMd = () =>
    quality
      .exportReport({ id: report.id })
      .then(({ path }) => notify(z.exported(path), 'ok'))
      .catch((e: unknown) => notify(errorText(e), 'warn'));
  const tone = report.score >= 80 ? 'ok' : report.score >= 55 ? 'accent' : 'warn';
  return (
    <div className="stack" style={{ gap: 12, maxWidth: 900 }}>
      <div className="row row--wrap" style={{ gap: 16, alignItems: 'center' }}>
        <div className="stack" style={{ gap: 0 }}>
          <span className="caps dim">{z.score}</span>
          <strong style={{ fontSize: 44, lineHeight: 1 }}>{report.score}</strong>
        </div>
        <Badge tone={tone}>{report.score >= 80 ? 'хорошо' : report.score >= 55 ? 'есть над чем работать' : 'нужна серьёзная правка'}</Badge>
        <span className="mono dim">
          {z.severity['high']}: {report.counts.high} · {z.severity['medium']}: {report.counts.medium} · {z.severity['low']}: {report.counts.low}
        </span>
        <span className="mono dim">{z.pagesFiles(report.pages, report.files)}</span>
        {report.rendered && <Badge tone="ok">{z.inBrowser}</Badge>}
        <Button small onClick={() => void exportMd()}>
          {z.exportBtn}
        </Button>
      </div>
      <div className="mono dim" style={{ fontSize: 11 }}>
        {report.target}
      </div>
      {report.change && <ChangeBlock report={report} rules={rules} />}
      <div className="row row--wrap" style={{ gap: 6 }}>
        <Chip active={area === 'all'} onClick={() => setArea('all')}>
          {z.all}
        </Chip>
        {AREAS.map((a) => (
          <Chip key={a} active={area === a} onClick={() => setArea(a)}>
            {z.area[a]}
          </Chip>
        ))}
      </div>
      {byRule.length === 0 ? <Empty>{z.clean}</Empty> : byRule.map(({ rule, items }) => <RuleCard key={rule.id} rule={rule} items={items} />)}
    </div>
  );
}

function QualityScreen() {
  const history = useQuery(() => quality.history(), [], ['quality']);
  const ruleList = useQuery(() => quality.rules(), []);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [deep, setDeep] = useState(false);
  const [tab, setTab] = useState<'report' | 'rules'>('report');
  const [current, setCurrent] = useState<QualityReport | null>(null);
  const rules = useMemo(() => new Map((ruleList.data ?? []).map((r) => [r.id, r])), [ruleList.data]);

  const run = () => {
    if (target.trim().length < 3) return;
    setBusy(true);
    quality
      .run({ target, deep: deep && /^https?:\/\//i.test(target.trim()) })
      .then((report) => {
        setCurrent(report);
        setTab('report');
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(false));
  };

  const past = (history.data ?? []).filter((r) => r.id !== current?.id);
  const shown = current ?? history.data?.[0] ?? null;
  // report ⇄ rules: the other one comes in from its chip's side (lib/swap.ts)
  const swapRef = useRef<HTMLDivElement>(null);
  useSwapIn(swapRef, tab, ['report', 'rules']);

  return (
    <>
      <ScreenHeader title={z.title} meta={z.intro} />
      <div className="screen__body" style={{ padding: 'var(--space-6)' }}>
        <div className="stack" style={{ gap: 16 }} ref={swapRef}>
          <div className="row" style={{ gap: 10, maxWidth: 900 }}>
            <Input mono style={{ flex: 1 }} value={target} placeholder={z.placeholder} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} />
            <Button variant="primary" busy={busy} disabled={target.trim().length < 3} onClick={run}>
              {busy ? (deep ? z.runningDeep : z.running) : z.run}
            </Button>
          </div>
          <Toggle checked={deep} onChange={setDeep} label={z.deep} disabled={busy} />
          <div className="mono dim" style={{ fontSize: 11, maxWidth: 760 }}>
            {z.note}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Chip active={tab === 'report'} onClick={() => setTab('report')}>
              {z.tabReport}
            </Chip>
            <Chip active={tab === 'rules'} onClick={() => setTab('rules')} count={ruleList.data?.length}>
              {z.tabRules}
            </Chip>
          </div>

          {tab === 'report' &&
            (shown ? (
              <>
                <Report report={shown} rules={rules} />
                {past.length > 0 && (
                  <div className="stack" style={{ gap: 6, maxWidth: 900 }}>
                    <div className="caps dim">{z.history}</div>
                    {past.map((r) => (
                      <div key={r.id} className="row" style={{ gap: 10, cursor: 'pointer' }} onClick={() => setCurrent(r)}>
                        <Badge tone={r.score >= 80 ? 'ok' : r.score >= 55 ? 'accent' : 'warn'}>{r.score}</Badge>
                        <span className="mono">{r.target}</span>
                        <span className="mono dim">{r.finishedAt.slice(0, 16).replace('T', ' ')}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <Empty>{z.noReport}</Empty>
            ))}

          {tab === 'rules' && (
            <div className="stack" style={{ maxWidth: 900 }}>
              <div className="mono dim" style={{ fontSize: 11 }}>
                {z.rulesIntro(ruleList.data?.length ?? 0)}
              </div>
              {[...(ruleList.data ?? [])]
                .sort((a, b) => AREAS.indexOf(a.area) - AREAS.indexOf(b.area) || ORDER[a.severity] - ORDER[b.severity])
                .map((rule) => (
                  <RuleCard key={rule.id} rule={rule} />
                ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default defineUi({ id: 'quality', title: ru.nav.quality, sigil: 'spade', Screen: QualityScreen });
