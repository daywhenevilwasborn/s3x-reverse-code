import { useState } from 'react';
import { BOUNCE_REASONS, parseBounce, type BounceReason } from '@shared/email';
import { Button, Chip, Field, Modal, Textarea } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { notify } from '@renderer/store/ui';
import { leadsContract } from './contract';
import { useChanged } from '@renderer/lib/use-changed';

const leads = api(leadsContract);

/**
 * A message came back: paste the text of the bounce (the lead is found by the address inside it) or, from an open
 * lead, just pick the reason. A dead mailbox closes the address for good; a spam filter only pauses the lead.
 */
export function BounceModal({ open, leadId, onClose }: { open: boolean; leadId?: number; onClose: () => void }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState<BounceReason | null>(null);
  const [busy, setBusy] = useState(false);

  // every opening starts with an empty form
  if (useChanged(open, true) && open) {
    setText('');
    setReason(null);
  }

  if (!open) return null;
  const guessed = text.trim() ? parseBounce(text) : null;
  const effective = reason ?? guessed?.reason ?? null;

  const apply = async () => {
    setBusy(true);
    try {
      const result = await leads.bounce({ ...(text.trim() ? { text } : {}), ...(leadId !== undefined ? { leadId } : {}), ...(effective ? { reason: effective } : {}) });
      notify(ru.leads.email.bounced(result.lead.name, ru.leads.email.bounceReason[result.reason] ?? result.reason), 'ok');
      onClose();
    } catch (error) {
      notify(errorText(error), 'warn');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={ru.leads.email.bounceTitle}
      onClose={onClose}
      footer={
        <Button variant="primary" busy={busy} disabled={!text.trim() && leadId === undefined} onClick={() => void apply()}>
          {ru.leads.email.bounceApply}
        </Button>
      }
    >
      <div className="stack">
        <div className="dim">{ru.leads.email.bounceHint}</div>
        <Field>
          <Textarea rows={8} value={text} placeholder={ru.leads.email.bouncePlaceholder} onChange={(e) => setText(e.target.value)} />
        </Field>
        {guessed?.address && <div className="mono dim">{guessed.address}</div>}
        <div className="chips">
          {BOUNCE_REASONS.map((r) => (
            <Chip key={r} active={effective === r} onClick={() => setReason(r)}>
              {ru.leads.email.bounceReason[r]}
            </Chip>
          ))}
        </div>
      </div>
    </Modal>
  );
}
