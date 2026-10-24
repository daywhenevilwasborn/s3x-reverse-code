import type { CSSProperties } from 'react';
import { cx } from '../lib/cx';

/**
 * Brand glyphs drawn as SVG (not font characters, so they look the same on every system and never
 * turn into colour emoji). Colours come from tokens via CSS (`currentColor` / archetype classes).
 */
export const SIGILS = ['spade', 'fleur', 'diamond', 'ring'] as const;
export type SigilName = (typeof SIGILS)[number];

/** Text form of a sigil (used in log lines and the signal log). */
export const SIGIL_CHAR: Record<SigilName, string> = { spade: '♠', fleur: '⚜', diamond: '⟡', ring: '○' };

const SIGIL_PATHS: Record<SigilName, string> = {
  spade:
    'M12 2.6C10.2 5.4 5 9.6 5 13.6c0 2.5 2 3.9 4 3.6 1.1-.2 1.9-.8 2.4-1.5L10.4 21.4h3.2l-1-5.7c.5.7 1.3 1.3 2.4 1.5 2 .3 4-1.1 4-3.6 0-4-5.2-8.2-7-11z',
  fleur:
    'M12 2.4c1.9 2.6 2.4 6.2.1 9.9C9.7 8.6 10.2 5 12 2.4zM11.2 13.4C9.4 10.8 5.6 10.4 4.4 12.8c-.8 1.7.4 3.5 2 3 -.8-.7-.6-2 .4-2.3 1.6-.5 3.3.6 4 1.6M12.8 13.4c1.8-2.6 5.6-3 6.8-.6.8 1.7-.4 3.5-2 3 .8-.7.6-2-.4-2.3-1.6-.5-3.3.6-4 1.6M8.6 14.6h6.8M12 15v4.6M9.6 21.4c.8-1.4 1.6-2 2.4-2s1.6.6 2.4 2',
  diamond: 'M12 2.4Q13.2 10.8 21.6 12 13.2 13.2 12 21.6 10.8 13.2 2.4 12 10.8 10.8 12 2.4z',
  ring: 'M12 4.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15z',
};

export function Sigil({ name, size = 12, className, title }: { name: SigilName; size?: number; className?: string; title?: string }) {
  return (
    <svg className={cx('sigil', `sigil--${name}`, className)} width={size} height={size} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      <path d={SIGIL_PATHS[name]} />
    </svg>
  );
}

export const ARCHETYPES = ['hush', 'pulse', 'frame', 'glitch'] as const;
export type Archetype = (typeof ARCHETYPES)[number];
/** Archetypes plus the small node forms of the graph. */
export type GlyphKind = Archetype | 'task' | 'signal' | 'project' | 'cluster' | 'ghost';

/**
 * The four simple fragments (2D versions of the scene's chrome icons):
 * hush = ring with a gap and a dot · pulse = two rings and a red core · frame = square frame with
 * two bars · glitch = two offset diamonds. Plus task (diamond), signal (ring), project (shard), cluster.
 */
export function ArchetypeIcon({ kind, size = 14, className, style, title }: { kind: GlyphKind; size?: number; className?: string; style?: CSSProperties; title?: string }) {
  return (
    <svg className={cx('glyph', `glyph--${kind}`, className)} width={size} height={size} viewBox="0 0 24 24" style={style} aria-hidden={title ? undefined : true} role={title ? 'img' : undefined}>
      {title && <title>{title}</title>}
      {kind === 'hush' && (
        <>
          <circle className="glyph__line" cx="12" cy="12" r="8.6" strokeDasharray="45.6 8.4" transform="rotate(16 12 12)" />
          <circle className="glyph__dot" cx="12" cy="12" r="1.7" />
        </>
      )}
      {kind === 'pulse' && (
        <>
          <circle className="glyph__line" cx="12" cy="12" r="9" />
          <circle className="glyph__line glyph__line--light" cx="12" cy="12" r="5.4" />
          <circle className="glyph__core" cx="12" cy="12" r="2.3" />
        </>
      )}
      {kind === 'frame' && (
        <>
          <rect className="glyph__line" x="3.6" y="3.6" width="16.8" height="16.8" />
          <path className="glyph__line glyph__line--light glyph__line--thin" d="M10.2 6.4v11.2M13.8 6.4v11.2" />
        </>
      )}
      {kind === 'glitch' && (
        <>
          <path className="glyph__line" d="M11 2.4l6 9.6-6 9.6-6-9.6z" />
          <path className="glyph__line glyph__line--alt" d="M13.4 1.4l6 9.6-6 9.6-6-9.6z" />
        </>
      )}
      {kind === 'task' && <path className="glyph__fill" d="M12 5l4.3 7-4.3 7-4.3-7z" />}
      {kind === 'signal' && <circle className="glyph__line" cx="12" cy="12" r="5.5" />}
      {kind === 'project' && <path className="glyph__line glyph__line--chrome" d="M5 18.5L8.4 4.8l7.8 2.6 3.4 7.4-6.4 5.2z" />}
      {kind === 'cluster' && (
        <>
          <circle className="glyph__dot" cx="8" cy="9" r="1.6" />
          <circle className="glyph__dot" cx="15.5" cy="8" r="1.6" />
          <circle className="glyph__dot" cx="12" cy="15.5" r="1.6" />
          <circle className="glyph__line glyph__line--thin" cx="12" cy="11" r="9" strokeDasharray="2 3" />
        </>
      )}
      {kind === 'ghost' && <circle className="glyph__line glyph__line--thin" cx="12" cy="12" r="6" strokeDasharray="2 2.4" />}
    </svg>
  );
}
