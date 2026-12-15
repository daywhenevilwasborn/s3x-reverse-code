import { useMemo, useRef, useState, type CSSProperties } from 'react';
import logoUrl from '../../../renderer/assets/brand/s3x-logo.png?inline';
import '@fontsource/mrs-saint-delafield/latin-400.css';
import '@fontsource/homemade-apple/latin-400.css';
import '@fontsource/cormorant-garamond/latin-600-italic.css';
import '@fontsource/cormorant-garamond/cyrillic-600-italic.css';
import '@fontsource/special-elite/latin-400.css';
import '@fontsource/reenie-beanie/latin-400.css';
import { barStarts, passBars } from './bars';
import ProfileQR from './ProfileQR';

/**
 * The S3X pass as the site draws it: void-chrome card, holographic logo foil that slides with the
 * tilt, the number, the holder and a barcode derived from the number. Click flips it to the back
 * (signature strip + QR of the profile). Same look as the site, without its animation library.
 */

const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const CHROME_TEXT: CSSProperties = {
  background: 'linear-gradient(180deg, #f4f7fa 0%, #99a2ad 52%, #e8ecf1 100%)',
  WebkitBackgroundClip: 'text',
  backgroundClip: 'text',
  WebkitTextFillColor: 'transparent',
};

// the same hands the site writes signatures in (bundled with the app, so nothing is fetched)
const SIGNATURES: Record<string, { family: string; size: number; track: number; italic?: boolean }> = {
  ink: { family: '"Mrs Saint Delafield", cursive', size: 27, track: 0 },
  script: { family: '"Homemade Apple", cursive', size: 13, track: 0 },
  serif: { family: '"Cormorant Garamond", Georgia, serif', size: 18, track: 0.04, italic: true },
  type: { family: '"Special Elite", "Courier New", monospace', size: 12, track: 0.08 },
  scrawl: { family: '"Reenie Beanie", cursive', size: 21, track: 0.02 },
  plain: { family: MONO, size: 11, track: 0.18, italic: true },
};

const EDGE = 'linear-gradient(135deg, rgba(220,228,240,0.55), rgba(220,228,240,0.06) 38%, rgba(220,228,240,0.26) 70%, rgba(220,228,240,0.5))';
const BG = 'radial-gradient(130% 110% at 18% 0%, #171b21 0%, #08090b 58%, #050607 100%)';
const HIDDEN: CSSProperties = { backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' };

export default function PassCard({
  designation,
  nickname,
  issued,
  signature,
  qrUrl,
}: {
  designation: string;
  nickname: string;
  issued?: string;
  signature?: string | null;
  qrUrl?: string;
}) {
  const sig = SIGNATURES[signature ?? ''] ?? SIGNATURES['plain']!;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0.5, y: 0.5 });
  const [flipped, setFlipped] = useState(false);
  const [over, setOver] = useState(false);
  const bars = useMemo(() => passBars(designation), [designation]);
  const total = bars.reduce((a, b) => a + b + 1, 0);
  // a pass without an issue date shows the day it was opened on
  const [today] = useState(() => new Date().toLocaleDateString('en-GB').replace(/\//g, '.'));
  const date = issued ?? today;

  const onMove = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  };
  const rotY = (pos.x - 0.5) * 28 + (flipped ? 180 : 0);
  const rotX = (0.5 - pos.y) * 20;
  const foilX = `${(1 - pos.x) * 100}%`;
  const starts = useMemo(() => barStarts(bars), [bars]);

  return (
    <div style={{ perspective: 900 }}>
      <div
        ref={ref}
        onPointerMove={onMove}
        onPointerEnter={() => setOver(true)}
        onPointerLeave={() => {
          setOver(false);
          setPos({ x: 0.5, y: 0.5 });
        }}
        onClick={() => setFlipped((v) => !v)}
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '1.586 / 1',
          cursor: 'pointer',
          userSelect: 'none',
          transformStyle: 'preserve-3d',
          transform: `rotateX(${rotX}deg) rotateY(${rotY}deg)`,
          transition: over ? 'transform 0.08s linear' : 'transform 0.6s cubic-bezier(.2,.8,.2,1)',
        }}
      >
        {/* back */}
        <div style={{ ...HIDDEN, position: 'absolute', inset: 0, borderRadius: 14, padding: 1, background: EDGE, transform: 'rotateY(180deg)' }}>
          <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', borderRadius: 13, background: BG, fontFamily: MONO }}>
            <div style={{ position: 'absolute', inset: 0, opacity: 0.07, pointerEvents: 'none', backgroundImage: 'repeating-linear-gradient(0deg, #fff 0 1px, transparent 1px 3px)' }} />
            <div style={{ position: 'absolute', left: 0, right: 0, top: '14%', height: '19%', background: 'linear-gradient(180deg, #020203, #15181d 48%, #020203)', boxShadow: '0 1px 0 rgba(220,228,240,0.12), 0 -1px 0 rgba(220,228,240,0.08)' }} />
            <div style={{ position: 'absolute', left: '6%', top: '40%', width: '52%', height: '19%', overflow: 'hidden', borderRadius: 2, background: 'repeating-linear-gradient(90deg, #d7dce3 0 2px, #c3c9d1 2px 4px)' }}>
              <p style={{ position: 'absolute', inset: 0, margin: 0, display: 'flex', alignItems: 'center', padding: '0 12px', whiteSpace: 'nowrap', overflow: 'hidden', fontFamily: sig.family, fontSize: sig.size, fontStyle: sig.italic ? 'italic' : 'normal', letterSpacing: `${sig.track}em`, color: '#1b2230' }}>{nickname}</p>
            </div>
            <p style={{ position: 'absolute', left: '6%', top: '61%', margin: 0, fontSize: 6, letterSpacing: '0.45em', color: '#5d6570' }}>HOLDER SIGNATURE</p>
            <p style={{ ...CHROME_TEXT, position: 'absolute', left: '6%', top: '71%', margin: 0, fontSize: '0.95rem', fontWeight: 300, lineHeight: 1, letterSpacing: '0.12em' }}>{designation}</p>
            <p style={{ position: 'absolute', left: '6%', top: '81%', margin: 0, fontSize: 5.5, letterSpacing: '0.3em', color: '#5d6570', whiteSpace: 'nowrap' }}>ONE NUMBER · ONE HOLDER · IT DOES NOT CHANGE</p>
            {qrUrl && (
              <div style={{ position: 'absolute', right: '6%', top: '38%', width: '27%', aspectRatio: '1 / 1' }}>
                <ProfileQR url={qrUrl} size={92} className="block h-full w-full" />
              </div>
            )}
            <p style={{ position: 'absolute', left: '6%', right: '6%', bottom: '7%', margin: 0, fontSize: 5.5, letterSpacing: '0.4em', color: '#4a525c', whiteSpace: 'nowrap' }}>S.3.X. · SACRUM EXO XIRATH · /u/{designation}</p>
          </div>
        </div>

        {/* front */}
        <div style={{ ...HIDDEN, position: 'absolute', inset: 0, borderRadius: 14, padding: 1, background: EDGE }}>
          <div style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden', borderRadius: 13, background: BG, fontFamily: MONO }}>
            <div style={{ position: 'absolute', inset: 0, opacity: 0.07, pointerEvents: 'none', backgroundImage: 'repeating-linear-gradient(0deg, #fff 0 1px, transparent 1px 3px)' }} />
            <div
              style={{
                position: 'absolute', right: '5%', top: '14%', width: '46%', height: '72%', pointerEvents: 'none',
                backgroundImage: 'linear-gradient(115deg, transparent 18%, rgba(130,175,255,0.9) 33%, rgba(255,150,210,0.85) 44%, rgba(255,235,150,0.85) 54%, rgba(130,255,205,0.85) 65%, transparent 82%)',
                backgroundSize: '260% 100%',
                backgroundPositionX: foilX,
                WebkitMaskImage: `url(${logoUrl})`, maskImage: `url(${logoUrl})`,
                WebkitMaskSize: 'contain', maskSize: 'contain',
                WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
                WebkitMaskPosition: 'center', maskPosition: 'center',
                mixBlendMode: 'screen', opacity: 0.8,
              }}
            />
            <img src={logoUrl} alt="" draggable={false} style={{ position: 'absolute', right: '5%', top: '14%', width: '46%', height: '72%', objectFit: 'contain', opacity: 0.16, pointerEvents: 'none' }} />
            <div style={{ position: 'absolute', left: '6%', top: '8%', display: 'flex', alignItems: 'center', gap: 8, fontSize: 8, letterSpacing: '0.42em', color: '#8a929c' }}>
              <span style={{ width: 6, height: 6, borderRadius: 9999, background: '#9060cc' }} />
              S.3.X. · PASS
            </div>
            <div style={{ position: 'absolute', left: '6%', top: '38%' }}>
              <p style={{ margin: '0 0 4px', fontSize: 7, letterSpacing: '0.5em', color: '#5d6570' }}>DESIGNATION</p>
              <p style={{ ...CHROME_TEXT, margin: 0, fontSize: '1.35rem', fontWeight: 300, lineHeight: 1, letterSpacing: '0.16em' }}>{designation}</p>
            </div>
            <div style={{ position: 'absolute', left: '6%', top: '62%' }}>
              <p style={{ margin: '0 0 4px', fontSize: 7, letterSpacing: '0.5em', color: '#5d6570' }}>HOLDER</p>
              <p style={{ margin: 0, maxWidth: '12rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.22em', color: '#cdd4dd' }}>{nickname}</p>
            </div>
            <div style={{ position: 'absolute', left: '6%', right: '6%', bottom: '7%', display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 7, lineHeight: 1.7, letterSpacing: '0.36em', color: '#5d6570' }}>
                <p style={{ margin: 0 }}>ISSUED {date}</p>
                <p style={{ margin: 0 }}>SACRUM EXO XIRATH</p>
              </div>
              <svg width="92" height="22" viewBox={`0 0 ${total} 10`} preserveAspectRatio="none" aria-hidden>
                {bars.map((w, i) => (
                  <rect key={i} x={starts[i]} y="0" width={w} height="10" fill="#aab3be" opacity={0.85} />
                ))}
              </svg>
            </div>
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', backgroundImage: `radial-gradient(circle at ${pos.x * 100}% ${pos.y * 100}%, rgba(255,255,255,0.16), transparent 46%)` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
