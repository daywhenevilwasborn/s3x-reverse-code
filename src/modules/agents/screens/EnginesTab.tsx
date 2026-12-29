import { useState } from 'react';
import { Badge, Button, Field, Input, Panel, Toggle } from '@renderer/components/ui';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { type AgentEngine } from '../contract';
import { useNow } from '@renderer/lib/use-now';
import { agents, isLocalUrl, isCliUrl, keyFree, run } from './office-parts';

// The engines tab: one row per model engine (key, budget, check), presets, and the daily leash on the office.

function LeashPanel() {
  const leash = useQuery(() => agents.leash(), [], ['agents']);
  const cap = leash.data?.cap ?? 60;
  const used = leash.data?.used ?? 0;
  const parallel = leash.data?.parallel ?? 8;
  return (
    <Panel title="Поводок: сколько офис делает сам">
      <p className="dim" style={{ margin: '0 0 10px' }}>
        Самостоятельно, без твоей кнопки, офис запускает не больше задач в день, чем здесь стоит, и не больше выбранного числа агентов одновременно. Счёт идёт по твоему местному дню и не сбрасывается перезапуском. Каждое «не запускаю, потому что…» пишется в журнал решений (вкладка «Лента»).
      </p>
      <div className="leash">
        <span className="mono">сегодня {used} / {cap}</span>
        <span className="meter__bar"><span style={{ width: `${cap ? Math.min(100, Math.round((used / cap) * 100)) : 100}%` }} /></span>
        {[20, 60, 120, 300].map((n) => (
          <Button key={n} small variant={cap === n ? 'primary' : 'ghost'} onClick={() => void run(() => agents.leashSet({ cap: n }), `> предел в день: ${n}`)}>{n}</Button>
        ))}
      </div>
      <div className="leash" style={{ marginTop: 8 }}>
        <span className="mono">одновременно агентов</span>
        {[2, 4, 6, 8, 12, 16].map((n) => (
          <Button key={n} small variant={parallel === n ? 'primary' : 'ghost'} onClick={() => void run(() => agents.leashSet({ parallel: n }), `> одновременно: ${n}`)}>{n}</Button>
        ))}
      </div>
    </Panel>
  );
}

// (checked against the providers' pages): what is free without a card, and what is not any more
const PRESETS: { name: string; baseUrl: string; model: string; hint: string; priority?: number; reqCap?: number }[] = [
  { name: 'Claude (подписка)', baseUrl: 'claude-cli://local', model: 'sonnet', hint: 'без ключа и денег: тратит лимиты подписки Claude, в которую вошёл Claude Code на этом ПК; модели sonnet / opus / haiku', priority: 1, reqCap: 40 },
  { name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', hint: 'ключ: platform.claude.com → API keys; платный, по балансу консоли; первый в очереди, 40 запросов в день', priority: 1, reqCap: 40 },
  { name: 'Ollama (локально)', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', hint: 'без ключа и лимитов, работает на твоей видеокарте; нужен Ollama' },
  { name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite', hint: 'ключ: aistudio.google.com, без карты; каждая модель со своим дневным лимитом, один ключ на все; бесплатные запросы Google может брать для обучения', reqCap: 400 },
  { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', hint: 'ключ: console.groq.com, без карты; 1000 запросов в день на модель, но не больше 8K токенов в минуту — длинный бриф не влезет' },
  { name: 'OpenRouter free', baseUrl: 'https://openrouter.ai/api/v1', model: 'nvidia/nemotron-3-ultra-550b-a55b:free', hint: 'ключ: openrouter.ai, без карты; 50 запросов в день на все бесплатные модели вместе (1000 — после разовой покупки кредитов на $10)', reqCap: 50 },
  { name: 'Z.AI GLM', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-4.7-flash', hint: 'ключ: z.ai, без карты; glm-4.7-flash и glm-4.5-flash бесплатны, контекст до 200K — для длинных брифов и разборов', priority: 18, reqCap: 300 },
  { name: 'SambaNova', baseUrl: 'https://api.sambanova.ai/v1', model: 'gpt-oss-120b', hint: 'ключ: cloud.sambanova.ai/apis; с ноября для бесплатного плана нужно привязать карту — по желанию; есть GLM-5.3 и gemma-4-31B-it', priority: 24, reqCap: 20 },
  { name: 'Cloudflare Workers AI', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/ID_АККАУНТА/ai/v1', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', hint: 'dash.cloudflare.com → Workers AI → «Use REST API»: там API-токен и Account ID; в «Адрес» вставь ID вместо ID_АККАУНТА; ~100 запросов 70B в день бесплатно, на обучение не берут', priority: 25, reqCap: 100 },
  { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', hint: 'с 05.11.2026 API только с оплатой (бесплатный план без API)' },
  { name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', model: 'gpt-oss-120b', hint: 'с ноября 2026 только пробные $5 на 30 дней и нужна карта' },
];

function EngineRow({ e }: { e: AgentEngine }) {
  const now = useNow(30_000);
  const [key, setKey] = useState('');
  const [reqCap, setReqCap] = useState(String(e.reqCap));
  const [tokenCap, setTokenCap] = useState(String(e.tokenCap));
  const [model, setModel] = useState(e.model);
  const [baseUrl, setBaseUrl] = useState(e.baseUrl);
  const [models, setModels] = useState<string[] | null>(null);
  const resting = e.cooldownUntil && new Date(e.cooldownUntil).getTime() > now;
  const save = (apiKey?: string) =>
    run(
      () =>
        agents.engineSave({
          slot: e.slot,
          name: e.name,
          // a bare Cloudflare account id typed into the address goes where the placeholder is
          baseUrl: /^[0-9a-f]{32}$/i.test(baseUrl.trim()) && e.baseUrl.includes('ID_АККАУНТА') ? e.baseUrl.replace('ID_АККАУНТА', baseUrl.trim().toLowerCase()) : baseUrl.trim() || e.baseUrl,
          model: model.trim() || e.model,
          priority: e.priority,
          enabled: e.enabled,
          reqCap: Math.max(0, Number(reqCap) || 0),
          tokenCap: Math.max(0, Number(tokenCap) || 0),
          ...(apiKey ? { apiKey } : {}),
        }),
      '> сохранено',
    );
  return (
    <Panel
      title={`№${e.slot} · ${e.name}`}
      actions={
        <Button small variant="ghost" onClick={() => void run(() => agents.engineRemove({ slot: e.slot }))}>
          убрать
        </Button>
      }
    >
      <p className="dim" style={{ margin: '0 0 6px' }}>{e.model} · приоритет {e.priority}</p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
        <Badge tone={e.hasKey || keyFree(e.baseUrl) ? 'ok' : 'warn'}>{isLocalUrl(e.baseUrl) ? 'локально, ключ не нужен' : isCliUrl(e.baseUrl) ? 'подписка Claude, ключ не нужен' : e.hasKey ? 'ключ есть' : 'нет ключа'}</Badge>
        {resting && <Badge tone="warn">{`отдыхает до ${formatDateTime(e.cooldownUntil!)}`}</Badge>}
        <Badge>{`сегодня: ${e.dayReq} запр. · ${e.dayTokens} ток.`}</Badge>
        <Badge>{`всего ок ${e.ok} · сбой ${e.fail}`}</Badge>
      </div>
      {e.lastError && <p className="dim" style={{ margin: '0 0 6px' }}>{e.lastError}</p>}
      {!isCliUrl(e.baseUrl) && (
        <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <Field label="Адрес">
            <Input value={baseUrl} onChange={(ev) => setBaseUrl(ev.target.value)} mono />
          </Field>
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6, alignItems: 'flex-end' }}>
        <Field label="Модель">
          <Input value={model} onChange={(ev) => setModel(ev.target.value)} mono />
        </Field>
        <Button
          disabled={!e.hasKey}
          onClick={() =>
            void run(async () => {
              setModels(await agents.engineModels({ slot: e.slot }));
            })
          }
        >
          список моделей
        </Button>
      </div>
      {models && (
        <div className="tagrow" style={{ marginBottom: 6, maxHeight: 120, overflow: 'auto' }}>
          {models
            .filter((m) => !model.trim() || m.toLowerCase().includes(model.trim().toLowerCase()) || m === e.model)
            .slice(0, 60)
            .map((m) => (
              <Button key={m} small variant="ghost" onClick={() => setModel(m)}>
                {m}
              </Button>
            ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
        <Field label="Лимит запросов в день (0 = без)">
          <Input value={reqCap} onChange={(ev) => setReqCap(ev.target.value)} inputMode="numeric" />
        </Field>
        <Field label="Лимит токенов в день (0 = без)">
          <Input value={tokenCap} onChange={(ev) => setTokenCap(ev.target.value)} inputMode="numeric" />
        </Field>
        <Button onClick={() => void save()}>применить</Button>
      </div>
      <div style={{ display: 'flex', gap: 6 }}>
        <Input value={key} onChange={(ev) => setKey(ev.target.value)} placeholder="вставить ключ (не показывается)" type="password" />
        <Button
          disabled={!key.trim()}
          onClick={() =>
            void save(key).then(() => setKey(''))
          }
        >
          сохранить ключ
        </Button>
      </div>
    </Panel>
  );
}

function TrialPanel() {
  const trial = useQuery(() => agents.engineTrial(), [], ['agents']);
  const t = trial.data;
  if (!t) return null;
  return (
    <div className="engines__wide">
      <Panel title="Испытание моделей">
        <p className="dim" style={{ margin: '0 0 8px' }}>
          {`движок №${t.slot} · ${formatDateTime(t.at)}`}
          {t.status === 'running' ? ' · ' : ''}
          {t.status === 'running' && 'идёт'}
        </p>
        {t.models.map((m) => (
          <div key={m.model} style={{ marginBottom: 8 }}>
            <div className="tagrow">
              <span className="mono">{m.model}</span>
              <Badge tone={m.passed === m.asked ? 'ok' : m.passed * 2 >= m.asked ? 'accent' : 'warn'}>{`верно ${m.passed} из ${m.asked}`}</Badge>
              {m.silent > 0 && <Badge tone="warn">{`не ответила: ${m.silent}`}</Badge>}
              {m.medianMs > 0 && <Badge>{`обычно ${(m.medianMs / 1000).toFixed(1)} с`}</Badge>}
            </div>
            {m.faults.length > 0 && <div className="dim">{[...new Set(m.faults)].join(' · ')}</div>}
          </div>
        ))}
      </Panel>
    </div>
  );
}

export function Engines() {
  const engines = useQuery(() => agents.engines(), [], ['agents']);
  const autorun = useQuery(() => agents.autorun(), [], ['agents']);
  const list = engines.data ?? [];
  const free = Array.from({ length: 24 }, (_, i) => i + 1).find((s) => !list.some((e) => e.slot === s));
  const add = (p: (typeof PRESETS)[number]) => {
    if (!free) return;
    void run(() => agents.engineSave({ slot: free, name: p.name, baseUrl: p.baseUrl, model: p.model, priority: p.priority ?? free * 10, enabled: true, reqCap: p.reqCap ?? 100, tokenCap: 0 }), `> ${p.name} добавлен — вставь ключ`);
  };
  return (
    <div className="engines">
      <div className="engines__wide"><Panel title="Как это работает">
        <p className="dim" style={{ margin: 0 }}>
          Задача уходит первому по приоритету движку. Если у него кончился лимит или он ответил ошибкой, он отдыхает, а задача с тем же брифом и сводкой «что уже сделано» уходит следующему.
          Свободные ключи получаешь сам на сайтах движков; подписка ChatGPT/Grok API не даёт.
        </p>
        <div style={{ marginTop: 10 }}>
          <Toggle
            checked={autorun.data?.on ?? false}
            onChange={(on) => void run(() => agents.autorunSet({ on }), on ? '> автозапуск включён' : '> автозапуск выключен')}
            label="Автозапуск: брать задачи из очереди каждую минуту"
          />
        </div>
      </Panel></div>
      <div className="engines__wide"><LeashPanel /></div>
      <TrialPanel />
      {list.map((e) => (
        <EngineRow key={e.slot} e={e} />
      ))}
      {free && (
        <div className="engines__wide"><Panel title="Добавить движок">
          <div className="tagrow">
            {PRESETS.map((p) => (
              <Button key={p.name} small onClick={() => add(p)} title={p.hint}>
                + {p.name}
              </Button>
            ))}
          </div>
        </Panel></div>
      )}
    </div>
  );
}
