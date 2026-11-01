import { useState } from 'react';
import { Badge, Button, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { notify } from '@renderer/store/ui';
import { qualityContract, type QualityPitch } from '@modules/quality/contract';

const quality = api(qualityContract);

/** An audit of the lead's own site and a ready paragraph for the first letter, built only from what the check found. */
export function AuditPitch({ url, language, onKeep }: { url: string; language: string; onKeep: (text: string) => void }) {
  const z = ru.leads.audit;
  const [busy, setBusy] = useState(false);
  const [pitch, setPitch] = useState<QualityPitch | null>(null);
  const [text, setText] = useState('');
  const lang = language === 'pl' ? 'pl' : 'en';

  const run = () => {
    setBusy(true);
    quality
      .run({ target: url })
      .then((report) => quality.pitch({ id: report.id, language: lang }).then((p) => ({ p, report })))
      .then(({ p, report }) => {
        setPitch(p);
        setText(p.text);
        if (report.change) notify(z.changed(report.change.previousScore, report.score), 'ok');
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(false));
  };

  return (
    <div className="stack stack--tight">
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <div className="caps dim">{z.title}</div>
        <Button small busy={busy} onClick={run}>
          {pitch ? z.again : z.run}
        </Button>
        {pitch && <Badge tone={pitch.score >= 80 ? 'ok' : pitch.score >= 55 ? 'accent' : 'warn'}>{pitch.score}/100</Badge>}
      </div>
      {pitch && pitch.items.length === 0 && <div className="mono dim">{z.nothing}</div>}
      {pitch && pitch.items.length > 0 && (
        <>
          <Textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row" style={{ gap: 8 }}>
            <Button small onClick={() => void navigator.clipboard.writeText(text).then(() => notify(z.copied, 'ok'))}>
              {z.copy}
            </Button>
            <Button small onClick={() => onKeep(text)}>
              {z.keep}
            </Button>
          </div>
          <div className="mono dim" style={{ fontSize: 11 }}>
            {z.note}
          </div>
        </>
      )}
    </div>
  );
}
