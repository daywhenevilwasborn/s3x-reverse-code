import { useMemo, useState } from 'react';
import { Button, Chip, Empty, ScreenHeader, Select } from '@renderer/components/ui';
import { JobRow } from '@renderer/components/JobsTray';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { errorText } from '@renderer/lib/errors';
import { useQuery } from '@renderer/lib/use-query';
import { defineUi } from '@renderer/module-types';
import { notify } from '@renderer/store/ui';
import { cityKey, countryOf, NICHES, STATES, type Country } from './catalog';
import { finderContract } from './contract';

const finder = api(finderContract);

const toggle = <T,>(set: Set<T>, value: T): Set<T> => {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
};

/** The states as a tile map (rows and columns roughly where they lie), so a region is one click. */
function StateMap({ country, current, picked, coverage, onPick }: { country: Country; current: string; picked: Set<string>; coverage: Record<string, number>; onPick: (code: string) => void }) {
  return (
    <div className="usmap">
      {STATES.filter((s) => countryOf(s) === country).map((state) => {
        const keys = state.cities.map((c) => cityKey(c, state));
        const chosen = keys.some((k) => picked.has(k));
        const have = coverage[state.code] ?? 0;
        return (
          <button
            key={state.code}
            type="button"
            title={`${state.name}${have ? ` · ${ru.finder.leadsHere(have)}` : ''}`}
            className={cx('usmap__tile', have > 0 && 'usmap__tile--lit', chosen && 'usmap__tile--picked', current === state.code && 'usmap__tile--current')}
            style={{ gridRow: state.row + 1, gridColumn: state.col + 1 }}
            onClick={() => onPick(state.code)}
          >
            {state.code}
            {have > 0 && <span className="usmap__count">{have}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** the brands and shops that sell through their own site (01.12): one chip picks them all */
const BRANDS = NICHES.filter((n) => n.brand).map((n) => n.id);

function FinderScreen() {
  const z = ru.finder;
  const jobs = useQuery(() => finder.jobs(), [], ['finder']);
  const coverage = useQuery(() => finder.coverage(), [], ['leads', 'finder']);
  const [country, setCountry] = useState<Country>('PL');
  const [current, setCurrent] = useState('DS');
  const [cities, setCities] = useState<Set<string>>(new Set());
  const [niches, setNiches] = useState<Set<string>>(new Set(['tattoo', 'barber']));
  const [perCell, setPerCell] = useState('10');
  const [busy, setBusy] = useState(false);

  const state = useMemo(() => STATES.find((s) => s.code === current)!, [current]);
  const stateKeys = state.cities.map((c) => cityKey(c, state));
  const allOfState = stateKeys.every((k) => cities.has(k));
  const list = jobs.data ?? [];
  const finished = list.filter((j) => j.status !== 'running' && j.status !== 'queued');

  const start = () => {
    if (cities.size === 0 || niches.size === 0) return;
    setBusy(true);
    finder
      .start({ cities: [...cities], niches: [...niches], perCell: Number(perCell) })
      .then(() => {
        notify(z.started, 'ok');
        setCities(new Set());
      })
      .catch((e: unknown) => notify(errorText(e), 'warn'))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <ScreenHeader title={z.title} meta={z.intro} />
      <div className="screen__body" style={{ padding: 'var(--space-6)' }}>
        <div className="row row--wrap" style={{ gap: 40, alignItems: 'flex-start' }}>
          <div className="stack">
            <div className="row" style={{ gap: 6 }}>
              {(['PL', 'US', 'GB', 'CIS'] as Country[]).map((code) => (
                <Chip
                  key={code}
                  active={country === code}
                  onClick={() => {
                    setCountry(code);
                    setCurrent(code === 'PL' ? 'DS' : code === 'GB' ? 'LDN' : code === 'CIS' ? 'KAZ' : 'TX');
                  }}
                >
                  {code === 'PL' ? z.countryPL : code === 'GB' ? z.countryGB : code === 'CIS' ? z.countryCIS : z.countryUS}
                </Chip>
              ))}
            </div>
            <StateMap
              country={country}
              current={current}
              picked={cities}
              coverage={coverage.data ?? {}}
              onPick={(code) => setCurrent(code)}
            />
            <div className="dim mono" style={{ maxWidth: 640, fontSize: 11 }}>
              {country === 'CIS' ? z.noteCIS : z.note}
            </div>
          </div>

          <div className="stack" style={{ minWidth: 320, maxWidth: 520, flex: 1 }}>
            <div className="caps dim">
              {z.cities} · {state.name}
            </div>
            <div className="row row--wrap" style={{ gap: 6 }}>
              <Chip
                active={allOfState}
                onClick={() =>
                  setCities((prev) => {
                    const next = new Set(prev);
                    for (const k of stateKeys) allOfState ? next.delete(k) : next.add(k);
                    return next;
                  })
                }
              >
                {country === 'PL' ? z.wholeVoivodeship : country === 'GB' ? z.wholeRegion : country === 'CIS' ? z.wholeCountry : z.wholeState}
              </Chip>
              {state.cities.map((c) => {
                const key = cityKey(c, state);
                return (
                  <Chip key={key} active={cities.has(key)} onClick={() => setCities((prev) => toggle(prev, key))}>
                    {c.name}
                  </Chip>
                );
              })}
            </div>

            <div className="caps dim">{z.niches}</div>
            <div className="row row--wrap" style={{ gap: 6 }}>
              <Chip active={niches.size === NICHES.length} onClick={() => setNiches(niches.size === NICHES.length ? new Set() : new Set(NICHES.map((n) => n.id)))}>
                {z.allNiches}
              </Chip>
              <Chip
                active={BRANDS.every((id) => niches.has(id)) && niches.size === BRANDS.length}
                onClick={() => setNiches(BRANDS.every((id) => niches.has(id)) && niches.size === BRANDS.length ? new Set() : new Set(BRANDS))}
              >
                {z.brandNiches}
              </Chip>
              {NICHES.map((n) => (
                <Chip key={n.id} active={niches.has(n.id)} onClick={() => setNiches((prev) => toggle(prev, n.id))}>
                  {n.ru}
                </Chip>
              ))}
            </div>

            <div className="row row--wrap" style={{ gap: 12, alignItems: 'center' }}>
              <span className="dim">{z.perCell}</span>
              <Select
                value={perCell}
                onChange={setPerCell}
                options={['5', '10', '20', '30'].map((v) => ({ value: v, label: v }))}
              />
            </div>

            {cities.size > 0 && niches.size > 0 ? <div className="mono dim">{z.summary(cities.size, niches.size)}</div> : <div className="mono dim">{z.pickMore}</div>}
            <div className="row">
              <Button variant="primary" busy={busy} disabled={cities.size === 0 || niches.size === 0} onClick={start}>
                {z.go}
              </Button>
            </div>
          </div>
        </div>

        <div className="stack" style={{ marginTop: 'var(--space-6)', maxWidth: 760 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="caps dim">{z.jobs}</div>
            {finished.length > 0 && (
              <Button small variant="ghost" onClick={() => void finder.clear()}>
                {z.clear}
              </Button>
            )}
          </div>
          {list.length === 0 ? <Empty>{z.noJobs}</Empty> : list.map((job) => <JobRow key={job.id} job={job} />)}
        </div>
      </div>
    </>
  );
}

export default defineUi({ id: 'finder', title: ru.nav.finder, sigil: 'diamond', Screen: FinderScreen });
