import './osint.css';
import { lazy, Suspense, useState } from 'react';
import { ScreenHeader, Tabs } from '@renderer/components/ui';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { errorText } from '@renderer/lib/errors';
import { useArrival } from '@renderer/lib/use-changed';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi, type ScreenProps } from '@renderer/module-types';
import { useNav } from '@renderer/store/nav';
import { notify } from '@renderer/store/ui';
import { osintContract, type CaseFull } from './contract';
import { DossierView } from './DossierView';
import type { Target } from './MapView';

const osint = api(osintContract);
/** the map library is a megabyte: it is read when the section is opened, not at every start of REVERSE */
const MapView = lazy(() => import('./MapView').then((m) => ({ default: m.MapView })));
const t = ru.osint;
type Tab = 'map' | 'dossier';
const TABS = [
  { id: 'map', label: t.tabs.map },
  { id: 'dossier', label: t.tabs.dossier },
] as const;

/** «Разведка»: the open world on a map of its own, and the dossiers on firms. */
function OsintScreen({ params }: ScreenProps) {
  const [tab, setTab] = useState<Tab>('map');
  const [open, setOpen] = useState<number | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [layers, setLayers] = useState(0);
  const cases = useQuery(() => osint.cases(), [], ['osint']);
  if (useArrival(params)) {
    if (params.tab === 'dossier' || params.id) setTab('dossier');
    if (params.id) setOpen(params.id);
  }

  const look = async (job: () => Promise<CaseFull>) => {
    setTab('dossier');
    setBusy(true);
    try {
      setOpen((await job()).id);
    } catch (e) {
      notify(errorText(e), 'warn');
    } finally {
      setBusy(false);
    }
  };
  const investigate = (query: string) => void look(() => osint.investigate({ query }));

  return (
    <div className="screen">
      <ScreenHeader title={t.title} meta={t.meta(layers, cases.data?.length ?? 0)} actions={<Tabs tabs={TABS} value={tab} onChange={setTab} />} />
      <div className="screen__body screen__body--flush">
        <div className="osint">
          {tab === 'map' ? (
            <Suspense>
              <MapView
                target={target}
                onLayers={setLayers}
                onInvestigate={investigate}
                onCase={(id) => {
                  setOpen(id);
                  setTab('dossier');
                }}
              />
            </Suspense>
          ) : (
            <DossierView
              cases={cases.data}
              open={open}
              onOpen={setOpen}
              busy={busy}
              onInvestigate={investigate}
              onAgain={(id) => void look(() => osint.recheck({ id }))}
              onMap={(at) => {
                setTarget(at);
                setTab('map');
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

export default defineUi({
  id: 'osint',
  title: ru.nav.osint,
  sigil: 'diamond',
  Screen: OsintScreen,
  commands: () => [{ id: 'osint.dossier', title: t.dossier.start, keywords: 'osint nip krs firma досье', run: () => useNav.getState().go('osint', { tab: 'dossier' }) }],
});
