import { useEffect, useRef, useState } from 'react';
import { useOrb } from '@renderer/components/LlivelOrb';
import { MicButton, StartButton, StopButton } from '@renderer/components/scene-buttons';
import { Button, Empty, Input, Select } from '@renderer/components/ui';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { useLiveControl } from '@renderer/lib/use-live-control';
import { converse, stopAll, toggleVoice } from '@renderer/lib/converse';
import { speak, stopSpeaking } from '@renderer/lib/voice';
import { useQuery } from '@renderer/lib/use-query';
import { useLlivel, type Persona } from '@renderer/store/llivel';
import { useSessions } from '@renderer/store/sessions';
import { agentsContract } from '../contract';
import { tr } from '@renderer/i18n/language';
import { readableResult } from '@shared/text';

const agents = api(agentsContract);

const trim = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const MODE_TEXT: Record<string, string> = { listening: 'слушаю…', thinking: 'думаю…', speaking: 'говорю' };
const NAME: Record<Persona, string> = { llivel: 'Лливель', eye: 'Глаз' };
const SIGIL: Record<Persona, string> = { llivel: '♠', eye: '𓂀' };

/**
 * The presence screen of the two voices: Llivel (her chrome spade orb) and the Eye (the black-and-white glass orb).
 * The switch on top, or «Глаз, …» / «Llivel, …» said aloud, picks who answers; a question then goes to that one's
 * own Claude Code session in the bridge, the same conversation as in the session window.
 */
export function LlivelScreen() {
  const tasks = useQuery(() => agents.tasks({}), [], ['agents']);
  const running = useQuery(() => agents.tasks({ status: 'running' }), [], ['agents']);
  const feed = useQuery(() => agents.feed({ limit: 60 }), [], ['agents']);
  const who = useLlivel((s) => s.who);
  const info = useQuery(() => agents.voiceInfo({ who }), [who], []);
  const bridge = useQuery(() => agents.bridgeInfo(), [], ['agents']);
  const live = !!bridge.data?.sessions.some((x) => x.id === who && x.running);
  const [starting, setStarting] = useState(false);
  const orb = useOrb();
  const mode = useLlivel((s) => s.mode);
  const problem = useLlivel((s) => s.problem);
  const speakBack = useLlivel((s) => s.speakBack);
  const rate = useLlivel((s) => s.rate);
  const lines = useLlivel((s) => s.lines);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // the switch: the knob rides from Llivel (left) to the Eye (right), drawn live with the live controls on
  const personaRef = useRef<HTMLDivElement>(null);
  useLiveControl(personaRef, 'persona', { on: who === 'eye', rest: 1 });
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [busy, lines.length]);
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

  const mood = orb.state;
  const label = MODE_TEXT[mode] ?? (who === 'eye' ? (live ? 'вижу' : 'сессия спит') : orb.label);
  const doing = running.data?.[0];
  const events = feed.data ?? [];
  const facts = (() => {
    if (!doing) return null;
    const mine = events.filter((e) => e.taskId === doing.id);
    return { steps: mine.filter((e) => e.kind === 'engine').length, tools: mine.filter((e) => e.kind === 'tool').length, last: mine.find((e) => e.kind !== 'handoff')?.text ?? 'начинает' };
  })();
  const blocks = (tasks.data ?? []).filter((t) => (t.status === 'done' || t.status === 'waiting') && readableResult(t.result).length >= 80).slice(0, 5);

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
          {lines.length === 0 && !busy && <Empty>скажи или напиши</Empty>}
          {lines.map((l) => (
            <div key={l.id} className={cx('say', l.role === 'me' ? 'say--me' : 'say--her', l.role !== 'me' && l.who === 'eye' && 'say--eye')}>
              {l.role !== 'me' && <span className="say__who mono">{SIGIL[l.who ?? 'llivel']} {NAME[l.who ?? 'llivel']}</span>}
              {trim(l.text, 600)}
            </div>
          ))}
          {busy && <div className="say say--her say--think mono dim">думаю…</div>}
        </div>
      </aside>

      <section className={cx('llivel__stage', who === 'eye' && 'llivel__stage--eye')}>
        <span className="bracket bracket--tl" />
        <span className="bracket bracket--tr" />
        <span className="bracket bracket--bl" />
        <span className="bracket bracket--br" />
        <div ref={personaRef} className="persona" role="tablist" aria-label="Кто отвечает" data-who={who}>
          {/* the chrome skin draws the switch from the owner's sheet: a rail, Лливель's violet glass, a knob that slides */}
          <span className="persona__rail" aria-hidden />
          <span className="persona__fill" aria-hidden />
          <span className="persona__knob" aria-hidden />
          {(['llivel', 'eye'] as const).map((p) => (
            <button key={p} type="button" role="tab" aria-selected={who === p} aria-label={NAME[p]} title={NAME[p]} className={cx('persona__btn mono', who === p && 'persona__btn--on')} onClick={() => useLlivel.getState().setWho(p)}>
              <span className="persona__sigil">{SIGIL[p]}</span> {NAME[p]}
            </button>
          ))}
        </div>
        {/* the orb itself is the one presence of the whole app (PresenceLayer): it comes here and stands on this stage */}
        <div className="llivel__orb" data-presence-anchor />
        <div className="hudspec hudspec--tl mono">
          <b>{who === 'eye' ? 'eye.energy' : 'llivel.energy'}</b>
          <span>state {mode === 'idle' ? mood : mode}</span>
          <span>одна на всё приложение</span>
        </div>
        <div className="hudspec hudspec--tr mono">
          <b>{who === 'eye' ? 'eye.voice' : 'llivel.voice'}</b>
          <span>{info.data?.tts.voice ?? 'voice neural'}</span>
          <span className={cx(live ? 'persona__live' : 'persona__off')}>
            сессия {live ? 'живая' : 'не запущена'}
            {!live && bridge.data?.running !== undefined && (
              <StartButton
                starting={starting}
                title="новый разговор в мосте (память общая, это та же Лливель / тот же Глаз); старый разговор из терминала не трогается"
                onClick={() => {
                  setStarting(true);
                  void agents
                    // a NEW conversation: «continue» picked up the one open in the owner's terminal (two copies of one
                    // session writing one transcript); the memory files make the new one the same Llivel / Eye
                    .bridgeStart({ id: who, mode: 'new' })
                    .then(() => {
                      bridge.reload();
                      // Claude Code asks «trust this folder?» first in the home folder: show the window so it is answered
                      useSessions.getState().show(who);
                    })
                    .finally(() => setStarting(false));
                }}
              />
            )}
          </span>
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
          <MicButton on={mode === 'listening'} onClick={() => void toggleVoice()} title="Голосом: нажми, говори, пауза отправит" label="Говорить голосом" />
          <StopButton active={mode !== 'idle' || busy} onClick={() => void stopAll().then(() => setBusy(false))}>
            ■ стоп
          </StopButton>
          <Input
            value={text}
            placeholder={who === 'eye' ? 'написать Глазу…' : 'написать Лливель…'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void ask(text);
            }}
            disabled={busy}
          />
          <Button variant="primary" small disabled={!text.trim() || busy} onClick={() => void ask(text)}>
            →
          </Button>
          <Select
            className="llivel__speaker mono"
            value={info.data?.speaker ?? (who === 'eye' ? 'dmitry' : 'svetlana')}
            title={info.data ? `${info.data.tts.voice} · ${info.data.tts.engine}` : ''}
            aria-label="голос"
            options={(info.data?.speakers ?? ['xenia']).map((sp) => ({ value: sp, label: sp }))}
            onChange={(sp) => {
              void agents.voiceSet({ speaker: sp as 'svetlana' | 'xenia' | 'kseniya' | 'baya' | 'dmitry' | 'aidar' | 'eugene', who }).then(() => {
                info.reload();
                void speak(who === 'eye' ? 'Так звучит Глаз.' : 'Так я теперь звучу.');
              });
            }}
          />
          <Select
            className="llivel__speaker mono"
            value={String(rate)}
            title="скорость речи (тембр не меняется)"
            aria-label="скорость речи"
            options={[1, 1.15, 1.3, 1.5, 1.75].map((r) => ({ value: String(r), label: `×${r}` }))}
            onChange={(r) => useLlivel.getState().setRate(Number(r))}
          />
          <label className="llivel__speak mono" title={info.data ? `${tr(info.data.tts.voice)}. ${tr(info.data.stt.note)}` : ''}>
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
              <div className="mini__text">{trim(readableResult(t.result), 150)}</div>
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
