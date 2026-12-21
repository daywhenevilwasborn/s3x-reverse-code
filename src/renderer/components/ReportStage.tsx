import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { agentsContract } from '@modules/agents/contract';
import { useStage, type StageReport } from '../store/stage';
import { useLlivel } from '../store/llivel';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { reportBlocks } from '../lib/converse';
import { parseReport, type Block, type Report } from '../lib/report';
import { speak, stopSpeaking } from '../lib/voice';
import { swapIn } from '../lib/swap';
import { openBrowser } from './BrowserPanel';
import { uiLocale } from '@renderer/i18n/language';

const agents = api(agentsContract);

/** pictures already fetched by the main process, by address (a report is often opened again) */
const pictures = new Map<string, Promise<string>>();
const picture = (url: string): Promise<string> => {
  let p = pictures.get(url);
  if (!p) {
    p = agents.mediaFetch({ url }).then((r) => r.dataUrl);
    pictures.set(url, p);
    p.catch(() => pictures.delete(url));
  }
  return p;
};

function Picture({ url, alt }: { url: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    picture(url).then(
      (s) => alive && setSrc(s),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [url]);
  if (failed) return <div className="hudblock__nopic mono">картинка не загрузилась</div>;
  return src ? <img className="hudblock__img" src={src} alt={alt} draggable={false} /> : <div className="hudblock__nopic mono">загружаю…</div>;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const KIND: Record<Block['kind'], string> = { text: 'ЗАМЕТКА', chart: 'ГРАФИК', stat: 'ЦИФРА', list: 'СПИСОК', image: 'КАДР', video: 'ВИДЕО' };
const ORDER: Record<Block['kind'], number> = { stat: 0, chart: 1, video: 2, image: 3, text: 4, list: 5 };

function TextBlock({ b, focus }: { b: Extract<Block, { kind: 'text' }>; focus: boolean }) {
  const [page, setPage] = useState(0);
  const p = Math.min(page, b.pages.length - 1);
  // the next page of the note comes in from the side it lies on (lib/swap.ts)
  const textRef = useRef<HTMLParagraphElement>(null);
  const shownPage = useRef(p);
  useLayoutEffect(() => {
    const prev = shownPage.current;
    shownPage.current = p;
    if (prev !== p && textRef.current) swapIn([textRef.current], p > prev ? 'forward' : 'back');
  }, [p]);
  return (
    <>
      {b.title && <h3 className="hudblock__title">{b.title}</h3>}
      <p key={p} ref={textRef} className={cx('hudblock__text', focus && 'hudblock__text--focus')}>
        {b.pages[p]}
      </p>
      {b.pages.length > 1 && (
        <div className="hudblock__pager mono" onClick={(e) => e.stopPropagation()}>
          <button type="button" disabled={p === 0} onClick={() => setPage(p - 1)} aria-label="назад">
            ◂
          </button>
          <span className="hudblock__dots">
            {b.pages.map((_, i) => (
              <i key={i} className={cx(i === p && 'on')} />
            ))}
          </span>
          <span>
            {p + 1} / {b.pages.length}
          </span>
          <button type="button" disabled={p === b.pages.length - 1} onClick={() => setPage(p + 1)} aria-label="дальше">
            ▸
          </button>
        </div>
      )}
    </>
  );
}

function ChartBlock({ b }: { b: Extract<Block, { kind: 'chart' }> }) {
  const max = Math.max(...b.rows.map((r) => r.value), 1);
  return (
    <>
      {b.title && <h3 className="hudblock__title">{b.title}</h3>}
      <div className="hudchart">
        {b.rows.map((r, i) => (
          <div key={i} className="hudchart__row">
            <span className="hudchart__label">{r.label}</span>
            <span className="hudchart__bar">
              <motion.i initial={{ scaleX: 0 }} animate={{ scaleX: Math.max(0.02, r.value / max) }} transition={{ delay: 0.15 + i * 0.05, duration: 0.6 }} />
            </span>
            <span className="hudchart__val mono">{r.shown}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function BlockBody({ b, focus }: { b: Block; focus: boolean }) {
  switch (b.kind) {
    case 'text':
      return <TextBlock b={b} focus={focus} />;
    case 'chart':
      return <ChartBlock b={b} />;
    case 'stat':
      return (
        <>
          <div className="hudstat__value">{b.value}</div>
          <div className="hudstat__label">{b.label}</div>
        </>
      );
    case 'list':
      return (
        <>
          {b.title && <h3 className="hudblock__title">{b.title}</h3>}
          <ul className="hudlist">
            {b.items.map((it, i) => (
              <li key={i}>{it}</li>
            ))}
          </ul>
        </>
      );
    case 'image':
      return (
        <>
          <Picture url={b.url} alt={b.caption} />
          {b.caption && <div className="hudblock__cap mono">{b.caption}</div>}
        </>
      );
    case 'video':
      return (
        <button
          type="button"
          className="hudvideo"
          title="открыть видео во встроенном браузере"
          onClick={(e) => {
            e.stopPropagation();
            useStage.getState().hide();
            void openBrowser(b.url);
          }}
        >
          <Picture url={b.thumb} alt={b.caption} />
          <span className="hudvideo__play">▶</span>
          {b.caption && <span className="hudblock__cap mono">{b.caption}</span>}
        </button>
      );
  }
}

/** The first sentence (or the first ~160 characters) — the screen shows the rest, the voice says the gist. */
const gist = (text: string): string => {
  const first = text.split(/(?<=[.!?…])\s+/)[0] ?? '';
  return first.length > 170 ? `${first.slice(0, 160).replace(/\s+\S*$/, '')}…` : first;
};

/** What is said for the block in front: the gist only, never the whole card. */
const spoken = (b: Block): string => {
  switch (b.kind) {
    case 'text':
      return b.title ? `${b.title}. ${gist(b.pages[0] ?? '')}` : gist(b.pages[0] ?? '');
    case 'chart': {
      const top = [...b.rows].sort((x, y) => y.value - x.value)[0];
      return top ? `${b.title}. Больше всего: ${top.label}, ${top.shown}.` : b.title;
    }
    case 'stat':
      return `${b.label}: ${b.value}.`;
    case 'list':
      return `${b.title}. ${b.items.slice(0, 2).join('; ')}.`;
    default:
      return b.caption;
  }
};

/** The office's latest finished work as one report (when nothing in particular was offered). */
async function officeReport(): Promise<Report> {
  const tasks = await reportBlocks();
  const blocks: Block[] = [];
  const sources = new Set<string>();
  for (const t of tasks) {
    const r = parseReport(t.result, t.title);
    blocks.push(...r.blocks.slice(0, 4).map((b) => (b.kind === 'text' && !b.title ? { ...b, title: `${t.agentName} · ${t.title}` } : b)));
    r.sources.forEach((s) => sources.add(s));
  }
  return { title: 'Готовое в офисе', blocks, sources: [...sources] };
}

function History({ past, onPick }: { past: StageReport[]; onPick: (r: StageReport) => void }) {
  if (past.length === 0) return <div className="mono dim">раньше ничего не показывала</div>;
  return (
    <div className="hudhistory">
      {past.map((r) => (
        <button key={r.id} type="button" className="hudblock hudhistory__item" onClick={() => onPick(r)}>
          <div className="hudblock__head mono">
            <span>{r.who === 'eye' ? '𓂀 ГЛАЗ' : '♠ ЛЛИВЕЛЬ'}</span>
            <span>{new Date(r.at).toLocaleString(uiLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          <h3 className="hudblock__title">{r.title}</h3>
        </button>
      ))}
    </div>
  );
}

/**
 * The report on screen (the Rose level): a wall of HUD panels — notes that page, bar charts, big numbers, pictures and
 * videos — with the sources stacked behind. The orb steps into the corner while it presents (the presence layer moves
 * it). «дальше» / arrows move the one in front and it is read aloud; «разложи» sorts by kind, «история» lists earlier
 * reports, «закрой» or Esc put it away.
 */
export function ReportStage() {
  const open = useStage((s) => s.open);
  const index = useStage((s) => s.index);
  const given = useStage((s) => s.report);
  const tidy = useStage((s) => s.tidy);
  const history = useStage((s) => s.history);
  const past = useStage((s) => s.past);
  const [office, setOffice] = useState<Report | null>(null);

  useEffect(() => {
    if (!open || given) return;
    let alive = true;
    void officeReport().then((r) => alive && setOffice(r));
    return () => {
      alive = false;
    };
  }, [open, given]);

  const report: Report | null = useMemo(() => (given ? parseReport(given.text, given.title) : office), [given, office]);
  const blocks = useMemo(() => {
    const list = report?.blocks ?? [];
    return tidy ? [...list].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]) : list;
  }, [report, tidy]);
  const focusAt = Math.min(index, Math.max(0, blocks.length - 1));

  // the block in front is read aloud when it is chosen (not on opening: the summary was already said)
  useEffect(() => {
    if (!open || index === 0) return;
    const b = blocks[focusAt];
    if (b && useLlivel.getState().speakBack) void speak(spoken(b));
  }, [open, index, focusAt, blocks]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const st = useStage.getState();
      if (e.key === 'Escape') {
        st.hide();
        stopSpeaking();
      } else if (e.key === 'ArrowRight') st.go(Math.min(blocks.length - 1, st.index + 1));
      else if (e.key === 'ArrowLeft') st.go(Math.max(0, st.index - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, blocks.length]);

  const sources = report?.sources ?? [];
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="repstage" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} role="dialog" aria-label="Отчёт">
          <header className="repstage__top">
            <div className="repstage__name">
              <span className="mono">ОТЧЁТ //</span> {report?.title ?? '…'}
            </div>
            <div className="repstage__tools mono">
              <button type="button" className={cx(history && 'on')} onClick={() => useStage.getState().setHistory(!history)}>
                история
              </button>
              <button type="button" className={cx(tidy && 'on')} onClick={() => useStage.getState().setTidy(!tidy)}>
                разложить
              </button>
              <button
                type="button"
                onClick={() => {
                  useStage.getState().hide();
                  stopSpeaking();
                }}
              >
                очистить
              </button>
            </div>
          </header>
          <div className="repstage__meta mono">
            блоков {blocks.length} · источников {sources.length} · ← → · «дальше» · «разложи» · «история» · «закрой»
          </div>
          {history ? (
            <History past={past} onPick={(r) => useStage.getState().show(r)} />
          ) : (
            <div className="repstage__wall">
              {blocks.map((b, i) => (
                <motion.article
                  key={`${b.kind}-${i}`}
                  layout
                  className={cx('hudblock', `hudblock--${b.kind}`, i === focusAt && 'hudblock--focus', b.kind === 'text' && (b.pages[0]?.length ?? 0) > 260 && 'hudblock--long')}
                  initial={{ opacity: 0, y: 22, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ delay: 0.05 * i, duration: 0.4 }}
                  onClick={() => useStage.getState().go(i)}
                >
                  <div className="hudblock__head mono">
                    <span>
                      {KIND[b.kind]} // {String(i + 1).padStart(2, '0')}
                    </span>
                    <span>{b.kind === 'text' ? `${b.pages.length} стр.` : ''}</span>
                  </div>
                  <BlockBody b={b} focus={i === focusAt} />
                </motion.article>
              ))}
              {sources.length > 0 && (
                <motion.article className="hudblock hudblock--sources" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.05 * blocks.length + 0.1 }}>
                  <div className="hudblock__head mono">
                    <span>ИСТОЧНИКИ // {sources.length}</span>
                  </div>
                  <div className="hudsources">
                    {sources.slice(0, 8).map((s, i) => (
                      <button key={s} type="button" className="hudsources__card mono" style={{ transform: `translate(${i * 3}px, ${i * 3}px)`, zIndex: 20 - i }} onClick={() => {
                          useStage.getState().hide();
                          void openBrowser(s);
                        }} title={s}>
                        [{i + 1}] {hostOf(s)}
                      </button>
                    ))}
                  </div>
                </motion.article>
              )}
              {blocks.length === 0 && <div className="mono dim">готовых отчётов нет</div>}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
