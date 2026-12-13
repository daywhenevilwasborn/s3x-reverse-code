import { useMemo, useState, type CSSProperties } from "react";
import { Empty } from "@renderer/components/ui";
import { api } from "@renderer/lib/api";
import { cx } from "@renderer/lib/cx";
import { errorText } from "@renderer/lib/errors";
import { formatDateTime, formatDay } from "@renderer/lib/format";
import { useQuery } from "@renderer/lib/use-query";
import {
  CHRONICLE_KINDS,
  habitatContract,
  type ChronicleChapter,
  type ChronicleKind,
} from "./contract";

/**
 * «Летопись» (13.12): the system's weeks on one silver line, newest first. A week is a chapter with its main event as
 * the headline; its events hang on the line with the mark of their kind; a click opens the record the line stands on.
 * Above the line two thin curves: what the system's memory gives the writer (the agents' exam) and its biggest deficit.
 */
const habitat = api(habitatContract);

export const CHRONICLE_GLYPH: Record<ChronicleKind, string> = {
  week: "☾",
  exam: "▣",
  rule: "◇",
  owner: "♠",
  knowledge: "✦",
  quest: "⟡",
  question: "◎",
  trust: "⊘",
  letter: "✉",
};

const KIND_LABEL: Record<ChronicleKind, string> = {
  week: "итоги",
  exam: "экзамены",
  rule: "правила",
  owner: "твоё слово",
  knowledge: "знания",
  quest: "квесты",
  question: "вопросы",
  trust: "доверие",
  letter: "ответы лидов",
};

function Record({ refId }: { refId: string }) {
  const rec = useQuery(() => habitat.chronicleRecord({ ref: refId }), [refId]);
  if (rec.error)
    return (
      <div className="hab-chron__rec is-error">{errorText(rec.error)}</div>
    );
  if (!rec.data)
    return <div className="hab-chron__rec is-loading mono">ЧИТАЮ ЗАПИСЬ…</div>;
  const r = rec.data;
  return (
    <div className="hab-chron__rec">
      <div className="hab-chron__rectitle">
        <span>{r.title}</span>
        <span className="mono">{r.ref}</span>
      </div>
      <dl className="hab-chron__fields">
        {r.lines.map((l, i) => (
          <div key={`${l.label}-${i}`} className="hab-chron__field">
            <dt>{l.label}</dt>
            <dd>{l.text}</dd>
          </div>
        ))}
      </dl>
      {r.url && (
        <a
          className="hab-chron__src mono"
          href={r.url}
          target="_blank"
          rel="noreferrer"
        >
          источник: {r.url}
        </a>
      )}
    </div>
  );
}

/** Two thin curves over the weeks, oldest on the left: memory in points (around zero) and the biggest deficit. */
function Curves({ chapters }: { chapters: ChronicleChapter[] }) {
  const weeks = [...chapters].reverse();
  const n = weeks.length;
  const x = (i: number): number => (n <= 1 ? 50 : 4 + (i * 92) / (n - 1));
  const memory = weeks.map((w, i) =>
    w.memory === null ? null : { x: x(i), v: w.memory },
  );
  const deficit = weeks.map((w, i) =>
    w.deficit === null ? null : { x: x(i), v: w.deficit.value },
  );
  const mem = memory.filter((p): p is { x: number; v: number } => p !== null);
  const def = deficit.filter((p): p is { x: number; v: number } => p !== null);
  const span = Math.max(10, ...mem.map((p) => Math.abs(p.v)));
  const yMem = (v: number): number => 20 - (v / span) * 16;
  const yDef = (v: number): number => 38 - v * 16;
  const last = (ps: { v: number }[]): { v: number } | undefined =>
    ps[ps.length - 1];
  const lastMem = last(mem);
  const lastDef = last(def);
  const lastDefTitle = [...chapters].find((c) => c.deficit)?.deficit?.title;
  return (
    <div
      className={cx(
        "hab-chron__curves",
        mem.length + def.length === 0 && "is-empty",
      )}
    >
      {mem.length + def.length > 0 && (
        <svg viewBox="0 0 100 42" preserveAspectRatio="none" aria-hidden="true">
          <line x1="2" x2="98" y1="20" y2="20" className="hab-chron__zero" />
          {mem.length > 1 && (
            <polyline
              className="hab-chron__mem"
              points={mem.map((p) => `${p.x},${yMem(p.v)}`).join(" ")}
            />
          )}
          {mem.map((p) => (
            <circle
              key={`m${p.x}`}
              className="hab-chron__memdot"
              cx={p.x}
              cy={yMem(p.v)}
              r="1.1"
            />
          ))}
          {def.length > 1 && (
            <polyline
              className="hab-chron__def"
              points={def.map((p) => `${p.x},${yDef(p.v)}`).join(" ")}
            />
          )}
          {def.map((p) => (
            <circle
              key={`d${p.x}`}
              className="hab-chron__defdot"
              cx={p.x}
              cy={yDef(p.v)}
              r="1.1"
            />
          ))}
        </svg>
      )}
      <div className="hab-chron__legend mono">
        <span className="is-mem">
          ПАМЯТЬ{" "}
          {lastMem
            ? `${lastMem.v > 0 ? "+" : ""}${lastMem.v} П.П.`
            : "— первый экзамен агентов ночью"}
        </span>
        <span className="is-def">
          ДЕФИЦИТ{" "}
          {lastDef
            ? `${lastDefTitle ?? ""} ${Math.round(lastDef.v * 100)} %`
            : "— снимки с 13.12"}
        </span>
      </div>
    </div>
  );
}

export function Chronicle() {
  const view = useQuery(() => habitat.chronicle(), [], ["habitat"]);
  const [off, setOff] = useState<ReadonlySet<ChronicleKind>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const chapters = useMemo(() => view.data?.chapters ?? [], [view.data]);
  const counts = useMemo(() => {
    const c = new Map<ChronicleKind, number>();
    for (const ch of chapters)
      for (const e of ch.events) c.set(e.kind, (c.get(e.kind) ?? 0) + 1);
    return c;
  }, [chapters]);
  const kinds = CHRONICLE_KINDS.filter((k) => counts.has(k));
  const toggle = (k: ChronicleKind): void =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  const filterKey = [...off].sort().join(",");

  return (
    <section className="hab-chron" aria-label="Летопись">
      <header className="hab-sec__head">
        <span className="hab-sec__title">ЛЕТОПИСЬ</span>
        <span className="hab-sec__hint">
          недели системы из журнала; клик по строке открывает запись
        </span>
        {kinds.length > 0 && (
          <div
            className="hab-chron__kinds"
            role="group"
            aria-label="Виды событий"
          >
            {kinds.map((k) => (
              <button
                key={k}
                type="button"
                className={cx(
                  "hab-chron__kind",
                  `is-${k}`,
                  off.has(k) && "is-off",
                )}
                aria-pressed={!off.has(k)}
                onClick={() => toggle(k)}
                title={KIND_LABEL[k]}
              >
                <span className="hab-chron__glyph" aria-hidden="true">
                  {CHRONICLE_GLYPH[k]}
                </span>
                <span>{KIND_LABEL[k]}</span>
                <b className="mono">{counts.get(k)}</b>
              </button>
            ))}
          </div>
        )}
      </header>
      {view.error ? (
        <Empty>{errorText(view.error)}</Empty>
      ) : !view.data ? (
        <div className="hab-boot">ЛЕТОПИСЬ · ЧИТАЮ ЖУРНАЛ…</div>
      ) : chapters.length === 0 ? (
        <Empty>за 12 недель в журнале нет событий обучения</Empty>
      ) : (
        <>
          <Curves chapters={chapters} />
          <ol className="hab-chron__line">
            {chapters.map((ch, i) => {
              const events = ch.events.filter(
                (e) => !off.has(e.kind) && e.ref !== ch.headlineRef,
              );
              return (
                <li
                  key={ch.week}
                  className="hab-chron__chapter"
                  style={{ "--i": Math.min(i, 10) } as CSSProperties}
                >
                  <span className="hab-chron__node" aria-hidden="true" />
                  <div className="hab-chron__head">
                    <span className="hab-chron__week mono">
                      НЕДЕЛЯ С {formatDay(ch.week).toUpperCase()}
                    </span>
                    {ch.memory !== null && (
                      <span
                        className={cx(
                          "hab-chron__chip",
                          ch.memory > 0
                            ? "is-up"
                            : ch.memory < 0
                              ? "is-down"
                              : "",
                        )}
                      >
                        память {ch.memory > 0 ? "+" : ""}
                        {ch.memory} п.п.
                      </span>
                    )}
                    {ch.deficit && ch.deficit.value >= 0.25 && (
                      <span className="hab-chron__chip is-deficit">
                        дефицит: {ch.deficit.title}{" "}
                        {Math.round(ch.deficit.value * 100)} %
                      </span>
                    )}
                  </div>
                  {ch.headlineRef ? (
                    <>
                      <h3 className="hab-chron__headline">
                        <button
                          type="button"
                          className="hab-chron__headbtn"
                          aria-expanded={open === ch.headlineRef}
                          onClick={() =>
                            setOpen(
                              open === ch.headlineRef ? null : ch.headlineRef,
                            )
                          }
                        >
                          {ch.headline}
                        </button>
                      </h3>
                      {open === ch.headlineRef && (
                        <Record refId={ch.headlineRef} />
                      )}
                    </>
                  ) : (
                    <h3 className="hab-chron__headline">{ch.headline}</h3>
                  )}
                  <ol className="hab-chron__events" key={filterKey}>
                    {events.map((e) => {
                      const isOpen = open === e.ref;
                      return (
                        <li
                          key={e.ref}
                          className={cx(
                            "hab-chron__ev",
                            `is-${e.kind}`,
                            isOpen && "is-open",
                          )}
                        >
                          <button
                            type="button"
                            className="hab-chron__evbtn"
                            aria-expanded={isOpen}
                            onClick={() => setOpen(isOpen ? null : e.ref)}
                          >
                            <span
                              className="hab-chron__glyph"
                              aria-hidden="true"
                            >
                              {CHRONICLE_GLYPH[e.kind]}
                            </span>
                            <time
                              className="hab-chron__time mono"
                              dateTime={e.at}
                            >
                              {formatDateTime(e.at)}
                            </time>
                            <span className="hab-chron__text">{e.text}</span>
                          </button>
                          {isOpen && <Record refId={e.ref} />}
                        </li>
                      );
                    })}
                    {events.length === 0 && (
                      <li className="hab-chron__quiet">
                        {ch.events.length > (ch.headlineRef ? 1 : 0)
                          ? "в этой неделе нет событий выбранных видов"
                          : "больше событий в эту неделю не было"}
                      </li>
                    )}
                  </ol>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
