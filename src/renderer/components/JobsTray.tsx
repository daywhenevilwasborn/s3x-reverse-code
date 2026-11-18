import { useState } from 'react';
import { finderContract, type FinderJob } from '@modules/finder/contract';
import { leadsContract, type LeadWork } from '@modules/leads/contract';
import { agentsContract, type AgentTask } from '@modules/agents/contract';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { useQuery } from '../lib/use-query';
import { Button } from './ui';

const finder = api(finderContract);
const leads = api(leadsContract);
const office = api(agentsContract);

const isActive = (j: FinderJob) => j.status === 'running' || j.status === 'queued';

/** A task with its progress bar. Used in the tray and on the finder screen. */
export function JobRow({ job }: { job: FinderJob }) {
  const z = ru.finder;
  const pct = job.cellsTotal > 0 ? Math.round((job.cellsDone / job.cellsTotal) * 100) : 0;
  return (
    <div className={cx('job', `job--${job.status}`)}>
      <div className="job__head">
        <span className="job__label">{job.label}</span>
        <span className="mono dim">{z.status[job.status]}</span>
      </div>
      <div className="job__bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="job__fill" style={{ width: `${job.status === 'done' ? 100 : pct}%` }} />
      </div>
      <div className="job__foot mono dim">
        <span>{job.status === 'running' && job.current ? job.current : z.cells(job.cellsDone, job.cellsTotal)}</span>
        <span>{z.addedShort(job.added)}</span>
        {isActive(job) && (
          <button type="button" className="job__stop" onClick={() => void finder.cancel({ id: job.id })}>
            {z.stop}
          </button>
        )}
      </div>
      {job.error && <div className="job__error mono">{job.error}</div>}
    </div>
  );
}

const workLabel = (w: LeadWork): string => (w.kind === 'site' ? ru.leads.work.site(w.name) : w.kind === 'screen' ? ru.leads.work.screen : ru.leads.work.search);
const workPct = (w: LeadWork): number => (w.total > 0 ? Math.min(100, Math.round((w.done / w.total) * 100)) : 0);

/** A look at sites that is going on: one lead (length unknown, a moving bar) or the background pass (counted). */
function WorkRow({ work }: { work: LeadWork }) {
  const z = ru.leads.work;
  const pct = workPct(work);
  return (
    <div className="job job--running">
      <div className="job__head">
        <span className="job__label">{workLabel(work)}</span>
        <span className="mono dim">{work.total > 0 ? `${pct}%` : '…'}</span>
      </div>
      <div className="job__bar" role="progressbar" aria-valuenow={work.total > 0 ? pct : undefined} aria-valuemin={0} aria-valuemax={100}>
        <div className={cx('job__fill', work.total === 0 && 'job__fill--unknown')} style={work.total > 0 ? { width: `${pct}%` } : undefined} />
      </div>
      <div className="job__foot mono dim">
        <span>{work.total > 0 ? z.step(work.done, work.total) : z.siteHint}</span>
      </div>
    </div>
  );
}

/** The agents' office: who works now and how many tasks wait their turn. */
function OfficeRow({ running, queued }: { running: AgentTask[]; queued: number }) {
  const now = running[0];
  return (
    <div className="job job--running">
      <div className="job__head">
        <span className="job__label">{now ? `Офис агентов: ${now.agentName}` : 'Офис агентов: очередь'}</span>
        <span className="mono dim">{running.length ? `работают ${running.length}` : ''}{queued ? ` · в очереди ${queued}` : ''}</span>
      </div>
      <div className="job__bar">
        <div className="job__fill job__fill--unknown" />
      </div>
      <div className="job__foot mono dim">
        <span>{now ? now.title.slice(0, 70) : 'следующая задача стартует в течение минуты'}</span>
      </div>
    </div>
  );
}

/**
 * Open or folded, as the owner left it (18.11): folded by default, because the office queue is almost always there and
 * the open card sat over the bottom rows of every list. The folded pill still shows the progress.
 */
const TRAY_KEY = 'reverse.jobsTray';
function trayOpenPref(): boolean {
  try {
    return localStorage.getItem(TRAY_KEY) === 'open';
  } catch {
    return false;
  }
}
function saveTrayOpen(open: boolean): void {
  try {
    localStorage.setItem(TRAY_KEY, open ? 'open' : 'min');
  } catch {
    /* private storage: the choice lasts until the window closes */
  }
}

/** Background tasks in the corner of every screen: collapse it and keep working, the task goes on. */
export function JobsTray() {
  const jobs = useQuery(() => finder.jobs(), [], ['finder']);
  const work = useQuery(() => leads.activity(), [], ['leads-work']);
  const agentsRunning = useQuery(() => office.tasks({ status: 'running' }), [], ['agents']);
  const agentsQueued = useQuery(() => office.tasks({ status: 'queued' }), [], ['agents']);
  const [open, setOpenState] = useState(trayOpenPref);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    saveTrayOpen(next);
  };
  const running = (jobs.data ?? []).filter(isActive);
  const looking = work.data ?? [];
  const busyAgents = agentsRunning.data ?? [];
  const queuedAgents = (agentsQueued.data ?? []).length;
  const officeOn = busyAgents.length + queuedAgents > 0;
  const count = running.length + looking.length + (officeOn ? 1 : 0);
  if (count === 0) return null;
  const first = running[0];
  const firstWork = looking[0];
  const pct = first ? (first.cellsTotal > 0 ? Math.round((first.cellsDone / first.cellsTotal) * 100) : 0) : firstWork ? workPct(firstWork) : 0;
  const title = first ? first.label : firstWork ? workLabel(firstWork) : 'Офис агентов';
  return (
    <div className={cx('jobs-tray', !open && 'jobs-tray--min')}>
      {open ? (
        <>
          <div className="jobs-tray__head">
            <span className="caps">{ru.finder.tray}</span>
            <Button small variant="ghost" onClick={() => setOpen(false)} title={ru.finder.minimize}>
              _
            </Button>
          </div>
          {running.map((job) => (
            <JobRow key={job.id} job={job} />
          ))}
          {looking.map((w) => (
            <WorkRow key={w.key} work={w} />
          ))}
          {officeOn && <OfficeRow running={busyAgents} queued={queuedAgents} />}
        </>
      ) : (
        <button type="button" className="jobs-tray__pill" onClick={() => setOpen(true)} title={title}>
          <span className="job__bar job__bar--mini">
            <span className="job__fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="mono">{first || count > 1 ? ru.finder.pill(pct, count) : ru.leads.work.pill(title)}</span>
        </button>
      )}
    </div>
  );
}
