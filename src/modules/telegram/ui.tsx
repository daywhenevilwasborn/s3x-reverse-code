import { useState } from 'react';
import { Badge, Button, ConfirmButton, Panel, ScreenHeader } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { formatDateTime } from '@renderer/lib/format';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { telegramContract } from './contract';

const tg = api(telegramContract);

/** «Телефон»: the Eye's Telegram bot for the owner only — how to set it up, the pairing code, the line's state. */
function TelegramScreen() {
  const state = useQuery(() => tg.state(), [], ['telegram', 'settings']);
  const go = useNav((s) => s.go);
  const [busy, setBusy] = useState(false);
  const s = state.data;
  const act = (fn: () => Promise<unknown>) => {
    setBusy(true);
    void fn()
      .then(() => state.reload())
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(false));
  };

  return (
    <div className="screen">
      <ScreenHeader
        title={ru.nav.telegram}
        meta={s ? (s.paired ? <Badge tone="ok">телефон привязан{s.bot ? ` · @${s.bot}` : ''}</Badge> : s.configured ? <Badge tone="warn">бот есть, телефон не привязан</Badge> : <Badge>не настроено</Badge>) : null}
      />
      <div className="screen__body">
        <div className="stack" style={{ display: 'grid', gap: 12, maxWidth: 820 }}>
        <Panel title="Связь">
          {!s ? (
            <span className="dim">…</span>
          ) : !s.configured ? (
            <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
              <li>
                В Telegram открой <b>@BotFather</b> → <span className="mono">/newbot</span> → придумай имя. Он пришлёт токен вида <span className="mono">123456789:AA…</span>.
              </li>
              <li>
                Вставь токен сам: Настройки → Секреты → «Токен бота Telegram для Глаза».{' '}
                <Button small variant="ghost" onClick={() => go('settings')}>
                  открыть настройки
                </Button>
              </li>
              <li>Вернись сюда и нажми «Привязать телефон».</li>
            </ol>
          ) : !s.paired ? (
            <div style={{ display: 'grid', gap: 8 }}>
              {s.pairing ? (
                <>
                  <div>
                    Отправь боту{s.bot ? ` @${s.bot}` : ''} одно сообщение: <b className="mono">/start {s.pairing.code}</b>
                  </div>
                  {s.pairing.link && (
                    <div className="dim">
                      или открой на телефоне: <span className="mono">{s.pairing.link}</span>
                    </div>
                  )}
                  <div className="dim mono">код действует до {formatDateTime(s.pairing.until)}; чужие сообщения бот не слышит</div>
                </>
              ) : (
                <div className="dim">Бот на связи. Привяжи свой телефон: появится одноразовый код на 10 минут.</div>
              )}
              <div>
                <Button variant="primary" busy={busy} onClick={() => act(() => tg.pairStart())}>
                  {s.pairing ? 'новый код' : 'Привязать телефон'}
                </Button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gap: 8 }}>
              <div>Глаз слушает только твой чат. {s.lastAt ? <span className="dim mono">последний опрос {formatDateTime(s.lastAt)}</span> : null}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  busy={busy}
                  onClick={() =>
                    act(async () => {
                      const r = await tg.test();
                      notify(r.ok ? 'отправлено: посмотри в Telegram' : r.error, r.ok ? 'ok' : 'warn');
                    })
                  }
                >
                  проверить связь
                </Button>
                <ConfirmButton onConfirm={() => act(() => tg.unpair())}>отвязать телефон</ConfirmButton>
              </div>
            </div>
          )}
          {s?.lastError ? <div className="dim mono" style={{ marginTop: 8 }}>&gt; {s.lastError}</div> : null}
        </Panel>
        <Panel title="Что умеет">
          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
            <li>
              <b>пока</b> (/away) — что было, пока тебя не было: тот же отчёт, что в Офисе
            </li>
            <li>
              <b>алтарь</b> (/altar) — письма, которые ждут «отпустить», и работа на Алтаре, с кнопками «да / нет»
            </li>
            <li>
              <b>тишина</b> (/silence) — остановить или пустить фоновые работы
            </li>
            <li>
              <b>статус</b> (/status) — запас писем, сбои, тишина
            </li>
            <li>Когда ты отошёл от компьютера (10 минут без клавиатуры и мыши), важные уведомления и новые карточки приходят и на телефон. За компьютером — только на экран.</li>
            <li>Действия Глаза из очереди подтверждений решаются только за компьютером.</li>
            <li className="dim">Тексты карточек (имя лида, тема, начало письма) проходят через серверы Telegram.</li>
          </ul>
        </Panel>
        </div>
      </div>
    </div>
  );
}

export default defineUi({ id: 'telegram', title: ru.nav.telegram, sigil: 'ring', Screen: TelegramScreen });
