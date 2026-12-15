import { useEffect, useState } from 'react';
import { Button, Modal, Select } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { notify } from '@renderer/store/ui';
import { IMPORT_FIELDS, leadsContract, type ImportMapping, type ImportPreview, type ImportSession } from './contract';
import { useChanged } from '@renderer/lib/use-changed';

const leads = api(leadsContract);
const SKIP = '';

/** Pick a file → map columns → dry run → commit. The file never leaves the main process. */
export function ImportWizard({ session, onClose }: { session: ImportSession | null; onClose: () => void }) {
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [dryRun, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);

  // a new file starts from the columns the main process guessed
  if (useChanged(session, true)) {
    setMapping(session?.mapping ?? {});
    setPreview(null);
  }
  // without a name column there is nothing to preview
  const preview = session && mapping.name ? dryRun : null;

  // every change of the mapping re-runs the dry run
  useEffect(() => {
    if (!session || !mapping.name) return;
    let live = true;
    leads
      .importPreview({ token: session.token, mapping })
      .then((p) => live && setPreview(p))
      .catch((e: unknown) => live && notify(errorText(e), 'warn'));
    return () => {
      live = false;
    };
  }, [session, mapping]);

  if (!session) return null;
  const options = [{ value: SKIP, label: ru.leads.wizard.skip }, ...session.columns.map((c) => ({ value: c, label: c }))];

  const commit = async () => {
    setBusy(true);
    try {
      const report = await leads.importCommit({ token: session.token, mapping });
      notify(ru.leads.importDone(report.imported, report.duplicates, report.errors.length, report.updated), report.errors.length ? 'warn' : 'ok');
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
      wide
      title={ru.leads.wizard.title(session.file)}
      onClose={onClose}
      footer={
        <>
          <span className="mono dim">{!mapping.name ? ru.leads.wizard.needName : preview ? ru.leads.wizard.summary(preview.fresh, preview.duplicates, preview.errorCount, preview.updates) : ''}</span>
          <span className="grow" />
          <Button variant="primary" busy={busy} disabled={!preview || preview.fresh === 0} onClick={() => void commit()}>
            {ru.leads.wizard.commit(preview?.fresh ?? 0)}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="mono dim">&gt; {ru.leads.wizard.mapHint(session.total)}</div>
        <div className="wizard__map">
          {IMPORT_FIELDS.map((field) => (
            <div key={field} className="wizard__row">
              <span>{ru.leads.wizard.fields[field] ?? field}</span>
              <Select
                value={mapping[field] ?? SKIP}
                options={options}
                onChange={(column) => {
                  const next = { ...mapping };
                  if (column === SKIP) delete next[field];
                  else next[field] = column;
                  setMapping(next);
                }}
              />
              <span className="mono dim wizard__eg">{mapping[field] ? (session.head[0]?.[mapping[field]!] ?? '') : ''}</span>
            </div>
          ))}
        </div>
        {preview && (
          <div className="wizard__dry mono">
            {preview.sample.map((r, i) => (
              <div key={i} className={r.duplicate ? 'dim' : undefined}>
                &gt; {r.name} · {r.channel}
                {r.city ? ` · ${r.city}` : ''}
                {r.duplicate ? ` · ${ru.leads.wizard.dupMark}` : ''}
              </div>
            ))}
            {preview.errors.slice(0, 5).map((e) => (
              <div key={e.line} className="wizard__err">
                &gt; {e.line}: {e.message}
              </div>
            ))}
            {preview.errorCount > 5 && <div className="dim">{ru.leads.wizard.more(preview.errorCount - 5)}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
