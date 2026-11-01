import { useEffect, useRef, useState } from 'react';
import { Orb3D, type OrbMood } from '@renderer/components/Orb3D';
import { useOrb } from '@renderer/components/LlivelOrb';
import { Button, Empty, Input } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { converse, stopAll, toggleVoice } from '@renderer/lib/converse';
import { speak, stopSpeaking } from '@renderer/lib/voice';
import { useQuery } from '@renderer/lib/use-query';
import { useDock } from '@renderer/store/dock';
import { useLlivel } from '@renderer/store/llivel';
import { systemContract, type ChatEntry } from '@modules/system/contract';
import { agentsContract } from './contract';

const system = api(systemContract);
const agents = api(agentsContract);

const trim = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const MODE_TEXT: Record<string, string> = { listening: 'слушаю…', thinking: 'думаю…', speaking: 'говорю' };

/** The presence screen: the 3D orb in the middle, what is being said on the left, finished work on the right, the microphone below. */
export function LlivelScreen() {
  const conversation = useDock((s) => s.conversation);
  const history = useQuery(() => system.history({ conversation }), [conversation], ['system']);
  const entries: ChatEntry[] = (history.data ?? []).slice(-8);
  const tasks = useQuery(() => agents.tasks({}), [], ['agents']);
  const running = useQuery(() => agents.tasks({ status: 'running' }), [], ['agents']);
  const feed = useQuery(() => agents.feed({ limit: 60 }), [], ['agents']);
  const info = useQuery(() => agents.voiceInfo(), [], []);
  const orb = useOrb();
  const mode = useLlivel((s) => s.mode);
  const problem = useLlivel((s) => s.problem);
  const speakBack = useLlivel((s) => s.speakBack);
  const lines = useLlivel((s) => s.lines);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries.length, busy, lines.length]);
  useEffect(() => () => stopSpeaking(), []);

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setText('');
    try {
      await converse(q);
    } finally {
      setBusy(false);
    }
  };

  const mood: OrbMood = orb.state === 'paused' ? 'paused' : orb.state === 'attention' ? 'attention' : orb.state === 'working' ? 'working' : 'idle';
  const label = MODE_TEXT[mode] ?? orb.label;
  const doing = running.data?.[0];
  const events = feed.data ?? [];
  const facts = (() => {
    if (!doing) return null;
    const mine = events.filter((e) => e.taskId === doing.id);
    return { steps: mine.filter((e) => e.kind === 'engine').length, tools: mine.filter((e) => e.kind === 'tool').length, last: mine.find((e) => e.kind !== 'handoff')?.text ?? 'начинает' };
  })();
  const blocks = (tasks.data ?? []).filter((t) => (t.status === 'done' || t.status === 'waiting') && t.result.length >= 120).slice(0, 5);

  return (
    <div className="llivel">
      <aside className="llivel__side llivel__side--left">
        <div className="hudtitle mono">диалог</div>
        <div className="llivel__quick">
          {['Покажи отчёт', 'Что в офисе?', 'Пауза', 'Продолжай'].map((c) => (
            <Button key={c} small variant="ghost" onClick={() => void ask(c)}>
              {c}
            </Button>
          ))}
        </div>
        <div className="llivel__log" ref={log}>
          {entries.length === 0 && !busy && <Empty>скажи или напиши</Empty>}
          {entries.map((e) =>
            e.role === 'user' ? (
              <div key={e.id} className="say say--me">
                {e.content}
              </div>
            ) : (
              <div key={e.id} className="say say--her">
                {trim(e.content, 600)}
              </div>
            ),
          )}
          {lines.map((l) => (
            <div key={l.id} className={cx('say', l.role === 'me' ? 'say--me' : 'say--her')}>
              {trim(l.text, 600)}
            </div>
          ))}
          {busy && <div className="say say--her mono dim">думаю…</div>}
        </div>
      </aside>

      <section className="llivel__stage">
        <span className="bracket bracket--tl" />
        <span className="bracket bracket--tr" />
        <span className="bracket bracket--bl" />
        <span className="bracket bracket--br" />
        <Orb3D mood={mood} className="llivel__orb" />
        <div className="hudspec hudspec--tl mono">
          <b>glass.core</b>
          <span>state {mode === 'idle' ? mood : mode}</span>
          <span>refraction 1.45</span>
        </div>
        <div className="hudspec hudspec--tr mono">
          <b>llivel.voice</b>
          <span>voice neural</span>
          <span>mic ctrl+space</span>
        </div>
        {doing && facts && (
          <div className="statecard">
            <div className="statecard__head mono">STATE // {trim(doing.agentName, 22)}</div>
            <div className="statecard__title">{trim(doing.title, 60)}</div>
            <div className="statecard__now">{trim(facts.last, 110)}</div>
            <div className="workcard__bar">
              <span style={{ width: `${Math.min(100, Math.max(6, Math.round((facts.steps / 5) * 100)))}%` }} />
            </div>
            <div className="statecard__stats mono">
              шагов {facts.steps} · инструментов {facts.tools}
            </div>
          </div>
        )}
        <div className={cx('llivel__label mono', `llivel__label--${mode}`)}>{label}</div>
        <div className="llivel__controls">
          <button type="button" className={cx('mic', mode === 'listening' && 'mic--on')} onClick={() => void toggleVoice()} title="Голосом: нажми, говори, пауза отправит" aria-pressed={mode === 'listening'}>
            <span className="mic__dot" />
          </button>
          {(
            <button type="button" className={cx('stopbtn', mode === 'idle' && !busy && 'stopbtn--idle')} onClick={() => void stopAll().then(() => setBusy(false))} title="Стоп: замолчать и отменить запрос (Esc)">
              ■ стоп
            </button>
          )}
          <Input
            value={text}
            placeholder="написать Лливель…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void ask(text);
            }}
            disabled={busy}
          />
          <Button variant="primary" small disabled={!text.trim() || busy} onClick={() => void ask(text)}>
            →
          </Button>
          <select
            className="llivel__speaker mono"
            value={info.data?.speaker ?? 'svetlana'}
            title={info.data ? `${info.data.tts.voice} · ${info.data.tts.engine}` : ''}
            onChange={(e) => {
              void agents.voiceSet({ speaker: e.target.value as 'svetlana' | 'xenia' | 'kseniya' | 'baya' }).then(() => {
                info.reload();
                void speak('Так я теперь звучу.');
              });
            }}
          >
            {(info.data?.speakers ?? ['xenia']).map((sp) => (
              <option key={sp} value={sp}>
                {sp}
              </option>
            ))}
          </select>
          <label className="llivel__speak mono" title={info.data ? `${info.data.tts.voice}. ${info.data.stt.note}` : ''}>
            <input type="checkbox" checked={speakBack} onChange={(e) => useLlivel.getState().setSpeakBack(e.target.checked)} /> голос
          </label>
        </div>
        {problem && <div className="llivel__problem mono">{problem}</div>}
      </section>

      <aside className="llivel__side llivel__side--right">
        <div className="hudtitle mono">готовое</div>
        {blocks.length === 0 ? (
          <Empty>здесь появятся отчёты</Empty>
        ) : (
          blocks.map((t) => (
            <article key={t.id} className={cx('mini', t.status === 'waiting' && 'mini--wait')}>
              <div className="mini__head mono">
                {t.agentName} · {t.status === 'waiting' ? 'ждёт «да»' : 'готово'}
              </div>
              <div className="mini__title">{trim(t.title, 70)}</div>
              <div className="mini__text">{trim(t.result.replace(/[#*_`>|-]+/g, ' ').replace(/\s+/g, ' ').trim(), 150)}</div>
              <Button small variant="ghost" onClick={() => void ask(`Расскажи коротко про результат задачи #${t.id}`)}>
                пересказать
              </Button>
            </article>
          ))
        )}
      </aside>
    </div>
  );
}
