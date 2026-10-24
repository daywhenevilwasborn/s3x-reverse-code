import { useState } from 'react';
import { finderContract, type FinderJob } from '@modules/finder/contract';
import { ru } from '../i18n/ru';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { useQuery } from '../lib/use-query';
import { Button } from './ui';

const finder = api(finderContract);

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

/** Background tasks in the corner of every screen: collapse it and keep working, the task goes on. */
export function JobsTray() {
  const jobs = useQuery(() => finder.jobs(), [], ['finder']);
  const [open, setOpen] = useState(true);
  const running = (jobs.data ?? []).filter(isActive);
  if (running.length === 0) return null;
  const first = running[0]!;
  const pct = first.cellsTotal > 0 ? Math.round((first.cellsDone / first.cellsTotal) * 100) : 0;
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
        </>
      ) : (
        <button type="button" className="jobs-tray__pill" onClick={() => setOpen(true)} title={first.label}>
          <span className="job__bar job__bar--mini">
            <span className="job__fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="mono">{ru.finder.pill(pct, running.length)}</span>
        </button>
      )}
    </div>
  );
}
