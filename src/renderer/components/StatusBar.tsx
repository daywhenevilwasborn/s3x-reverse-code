import { ru } from '../i18n/ru';
import { useApp } from '../store/app';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Bottom strip: version and keys on the left, today's outreach cycle on the right. */
export function StatusBar() {
  const version = useApp((s) => s.info?.version);
  const cycle = useApp((s) => s.cycle);
  const pct = cycle.limit > 0 ? Math.min(100, (cycle.sent / cycle.limit) * 100) : 0;
  return (
    <footer className="statusbar">
      <span className="statusbar__hints truncate">
        {version && <span>v{version}</span>}
        <span>{ru.shell.shortcuts}</span>
      </span>
      <div className="cycle" title={ru.reverse.cycleTitle(cycle.sent, cycle.limit)}>
        <span className="cycle__label">
          {ru.reverse.cycle} <b>{`${pad2(cycle.sent)} / ${pad2(cycle.limit)}`}</b>
        </span>
        <span className="cycle__bar">
          <i style={{ width: `${pct}%` }} />
        </span>
      </div>
    </footer>
  );
}

/** Corner brackets on the window corners and a thin tick ruler along the bottom edge. */
export function Frame() {
  return (
    <div className="frame" aria-hidden="true">
      <i className="frame__br frame__br--tl" />
      <i className="frame__br frame__br--tr" />
      <i className="frame__br frame__br--bl" />
      <i className="frame__br frame__br--br" />
      <i className="frame__ruler" />
      {/* the chrome edge of the thin skin: a ring and its glow, each holding a layer that turns (chrome.css) */}
      <i className="frame__edge">
        <i className="frame__spin" />
      </i>
      <i className="frame__glow">
        <i className="frame__spin" />
      </i>
    </div>
  );
}
