import { motion, useMotionTemplate, useMotionValue, useSpring, useTransform } from 'framer-motion'
import { useRef, useState } from 'react'
import logoUrl from '../../../renderer/assets/brand/s3x-logo.png?inline'
import { passBars } from './bars'

// The S3X ticket: one per event (an order, a drop, an entry), unlike the pass, which is one per
// person. Vertical, notched, with a foil face that shifts with the tilt and a paper-silver back.
// The stub below the perforation is torn off by dragging the light along it; what is printed on
// the stub is the code that opens one fragment. Laid out for 300 x 620 and scaled as one piece.

const W = 300
const H = 620
const PERF = 468
const R = 11 // side notch radius
const C = 14 // cut corner / top-bottom notch
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'

// the perforation teeth, shared by both pieces so the tear lines up
const TEETH: [number, number][] = (() => {
  const pts: [number, number][] = []
  let i = 0
  for (let x = R; x <= W - R; x += 6) pts.push([x, PERF + (i++ % 2 ? 2.2 : -2.2)])
  return pts
})()

const TOP_PATH = (() => {
  const back = [...TEETH].reverse().map(([x, y]) => `L${x} ${y}`).join(' ')
  return `M${C} 0 H${W / 2 - C} A${C} ${C} 0 0 0 ${W / 2 + C} 0 H${W - C} L${W} ${C} V${PERF - R} A${R} ${R} 0 0 0 ${W - R} ${PERF} ${back} L${R} ${PERF} A${R} ${R} 0 0 0 0 ${PERF - R} V${C} Z`
})()

const STUB_PATH = (() => {
  const fwd = TEETH.map(([x, y]) => `L${x} ${y}`).join(' ')
  return `M${R} ${PERF} ${fwd} L${W - R} ${PERF} A${R} ${R} 0 0 0 ${W} ${PERF + R} V${H - C} L${W - C} ${H} H${W / 2 + C} A${C} ${C} 0 0 0 ${W / 2 - C} ${H} H${C} L0 ${H - C} V${PERF + R} A${R} ${R} 0 0 0 ${R} ${PERF} Z`
})()

const NOISE = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='300' height='620'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.014 .024' numOctaves='3' seed='7'/><feColorMatrix values='0 0 0 0 .55 0 0 0 0 .55 0 0 0 0 .55 0 0 0 1.7 -.35'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>")`

const INK = '#07080b'
const BTN: React.CSSProperties = { border: '1px solid #333', background: 'rgba(255,255,255,0.05)', padding: '8px 16px', color: '#888', cursor: 'pointer' }
const T: React.CSSProperties = { position: 'absolute', margin: 0, whiteSpace: 'nowrap' }

type TicketProps = {
  kind?: string // ACCESS TICKET / ORDER TICKET / DROP TICKET
  number: string // ticket number
  holder: string
  entry: string // what the ticket is for
  date: string
  code?: string | null // the stub code — in the profile it arrives only after the tear
  note?: string | null // shown on the torn stub instead of a code (a ticket after the first of its collection)
  torn?: boolean // already torn when it is drawn
  confirmed?: boolean // the holder confirmed the parcel arrived
  onTear?: () => void // called once when the stub is torn
  width?: number
  className?: string
}

function Bars({ seed, color, height }: { seed: string; color: string; height: number }) {
  const list = passBars(seed)
  const total = list.reduce((a, b) => a + b + 1, 0)
  let x = 0
  return (
    <svg width="100%" height={height} viewBox={`0 0 ${total} 10`} preserveAspectRatio="none" aria-hidden>
      {list.map((w, i) => {
        const r = <rect key={i} x={x} y="0" width={w} height="10" fill={color} />
        x += w + 1
        return r
      })}
    </svg>
  )
}

export default function Ticket({ kind = 'ACCESS TICKET', number, holder, entry, date, code, note, torn: tornInitial = false, confirmed = false, onTear, width = 300, className = '' }: TicketProps) {
  const scale = width / W
  const box = useRef<HTMLDivElement>(null)
  const [flipped, setFlipped] = useState(false)
  const [torn, setTorn] = useState(tornInitial)

  const mx = useMotionValue(0.38)
  const my = useMotionValue(0.3)
  const sx = useSpring(mx, { stiffness: 120, damping: 18 })
  const sy = useSpring(my, { stiffness: 120, damping: 18 })
  const flip = useSpring(0, { stiffness: 100, damping: 15 })
  const tiltY = useTransform(sx, [0, 1], [-16, 16])
  const rotY = useTransform([tiltY, flip], ([a, b]) => (a as number) + (b as number))
  const rotX = useTransform(sy, [0, 1], [11, -11])
  const bgX = useTransform(sx, [0, 1], ['0%', '100%'])
  const bgY = useTransform(sy, [0, 1], ['0%', '100%'])
  const glareX = useTransform(sx, (v) => v * 100)
  const glareY = useTransform(sy, (v) => v * 100)
  const glare = useMotionTemplate`radial-gradient(circle at ${glareX}% ${glareY}%, rgba(255,255,255,0.5), rgba(255,255,255,0.08) 34%, transparent 58%)`

  // the tear: how far the light has been dragged along the perforation (in ticket units)
  const tear = useMotionValue(tornInitial ? W : 0)
  const tearW = useTransform(tear, (v) => v)
  const dragging = useRef(false)

  const onMove = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect()
    if (!r) return
    mx.set((e.clientX - r.left) / r.width)
    my.set((e.clientY - r.top) / r.height)
    if (dragging.current) tear.set(Math.max(0, Math.min(W, (e.clientX - r.left) / scale)))
  }
  const onLeave = () => { if (!dragging.current) { mx.set(0.38); my.set(0.3) } }

  const startTear = (e: React.PointerEvent) => {
    e.stopPropagation()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    dragging.current = true
  }
  const endTear = () => {
    if (!dragging.current) return
    dragging.current = false
    if (tear.get() > W * 0.86) {
      tear.set(W)
      setTorn(true)
      onTear?.()
    } else {
      tear.set(0)
    }
  }

  const reset = () => { tear.set(0); setTorn(false) }
  const doFlip = () => { const n = !flipped; setFlipped(n); flip.set(n ? 180 : 0) }

  const foil = 'linear-gradient(115deg, #1b1f55 0%, #6a3dff 11%, #ff3fa0 22%, #ffb347 32%, #20242f 42%, #2affc0 52%, #2f86ff 63%, #1a1250 74%, #b04bff 84%, #ff5fa8 92%, #1b1f55 100%), linear-gradient(#1b1f2a, #0b0c11)'

  const face = (side: 'front' | 'back', part: 'top' | 'stub') => (
    <div
      key={`${side}-${part}`}
      style={{
        position: 'absolute', left: 0, top: 0, overflow: 'hidden',
        width: W, height: H,
        clipPath: `path('${part === 'top' ? TOP_PATH : STUB_PATH}')`,
        backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden',
        transform: side === 'back' ? 'rotateY(180deg)' : undefined,
        fontFamily: MONO,
      }}
    >
      {side === 'front' ? (
        <>
          {/* the foil */}
          <motion.div
            style={{
              position: 'absolute', inset: 0,
              backgroundImage: foil,
              backgroundSize: '260% 260%, 100% 100%',
              backgroundPositionX: bgX,
              backgroundPositionY: bgY,
            }}
          />
          <motion.div style={{ position: 'absolute', inset: 0, backgroundImage: glare, mixBlendMode: 'overlay' }} />
          <div style={{ position: 'absolute', inset: 0, backgroundImage: NOISE, mixBlendMode: 'overlay', opacity: 0.55 }} />
          <div style={{ position: 'absolute', inset: 0, backgroundImage: 'repeating-linear-gradient(115deg, rgba(255,255,255,0.05) 0 1px, transparent 1px 5px)', mixBlendMode: 'overlay' }} />

          {/* wordmark and kind */}
          <p style={{ ...T, left: 24, top: 26, fontSize: 17, fontWeight: 700, letterSpacing: '0.1em', color: INK, lineHeight: 1 }}>S.3.X.</p>
          <p style={{ ...T, left: 24, top: 51, fontSize: 5.5, letterSpacing: '0.42em', color: 'rgba(7,8,11,0.6)' }}>SACRUM EXO XIRATH</p>
          <p style={{ ...T, right: 24, top: 28, fontSize: 6, lineHeight: 1.7, letterSpacing: '0.3em', color: INK, textAlign: 'right' }}>{kind}<br /><span style={{ opacity: 0.6 }}>ADMIT ONE</span></p>

          {/* index, plus marks */}
          <div style={{ position: 'absolute', left: 24, top: 93, fontSize: 6.5, lineHeight: 3.2, letterSpacing: '0.34em', color: INK }}>
            {['ENTRY', 'SIGNAL', 'FRAGMENT', 'PASS'].map((t) => (
              <p key={t} style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 12 }}>{t}<span style={{ opacity: 0.55 }}>+</span></p>
            ))}
          </div>

          {/* the logo as a black cut-out in the foil */}
          <div
            style={{
              position: 'absolute', left: 46, right: 46, top: 168, height: 170,
              background: INK,
              WebkitMaskImage: `url(${logoUrl})`, maskImage: `url(${logoUrl})`,
              WebkitMaskSize: 'contain', maskSize: 'contain',
              WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center', maskPosition: 'center',
              filter: 'drop-shadow(0 0 1.5px rgba(255,255,255,0.55))',
            }}
          />

          {/* number sticker on the right edge */}
          <div style={{ position: 'absolute', right: 10, top: 161, width: 24, height: 105, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 3, background: 'linear-gradient(180deg, rgba(255,255,255,0.65), rgba(190,200,230,0.5))', border: '0.5px solid rgba(7,8,11,0.4)' }}>
            <span style={{ whiteSpace: 'nowrap', fontSize: 6, letterSpacing: '0.18em', color: INK, transform: 'rotate(90deg)' }}>{number}</span>
          </div>

          {/* info block */}
          <div style={{ position: 'absolute', left: 24, right: 24, top: 358, border: '1px solid rgba(7,8,11,0.55)', padding: 10, fontSize: 6, lineHeight: 1.9, letterSpacing: '0.28em', color: INK, background: 'rgba(7,8,11,0.07)' }}>
            <p style={{ margin: 0, opacity: 0.6 }}>HOLDER</p>
            <p style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 8.5, fontWeight: 600, letterSpacing: '0.2em' }}>{holder.toUpperCase()}</p>
            <p style={{ margin: 0, marginTop: 4, opacity: 0.6 }}>FOR</p>
            <p style={{ margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 8.5, fontWeight: 600, letterSpacing: '0.2em' }}>{entry.toUpperCase()}</p>
          </div>

          {confirmed && (
            <div style={{ position: 'absolute', right: 34, top: 300, transform: 'rotate(-9deg)', border: '1.5px solid rgba(7,8,11,0.85)', padding: '4px 9px', fontSize: 8, fontWeight: 700, letterSpacing: '0.3em', color: INK, background: 'rgba(255,255,255,0.28)' }}>
              RECEIVED ✓
            </div>
          )}

          {/* the perforation line and the stub */}
          <div style={{ position: 'absolute', left: 15, right: 15, top: PERF, borderTop: '1px dashed rgba(7,8,11,0.5)' }} />
          <div style={{ position: 'absolute', left: 24, right: 24, top: PERF + 22 }}>
            <Bars seed={number + date} color={INK} height={44} />
            <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', fontSize: 5.5, letterSpacing: '0.3em', color: INK }}>
              <span>TICKET NO. {number}</span>
              <span>{date}</span>
            </div>
            <p style={{ margin: 0, marginTop: 10, fontSize: 5.5, letterSpacing: '0.3em', color: 'rgba(7,8,11,0.6)' }}>STUB · OPENS ONE FRAGMENT</p>
          </div>

          <div style={{ position: 'absolute', inset: 0, boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.35)' }} />
        </>
      ) : (
        <>
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(160deg, #e9ecf0, #bec5cd 38%, #dde1e6 66%, #adb5bf)' }} />
          <div style={{ position: 'absolute', inset: 0, backgroundImage: 'repeating-linear-gradient(90deg, rgba(0,0,0,0.035) 0 1px, transparent 1px 3px)' }} />
          <div style={{ position: 'absolute', inset: 0, backgroundImage: NOISE, mixBlendMode: 'multiply', opacity: 0.35 }} />

          <p style={{ ...T, left: 24, top: 26, fontSize: 11, fontWeight: 700, letterSpacing: '0.3em', color: '#14171c' }}>THE SYSTEM</p>
          <p style={{ ...T, right: 24, top: 28, fontSize: 6, letterSpacing: '0.3em', color: '#14171c' }}>{date}</p>
          <div style={{ position: 'absolute', left: 24, right: 24, top: 53, borderTop: '1px solid rgba(20,23,28,0.5)' }} />

          <div style={{ position: 'absolute', left: 24, right: 24, top: 71, fontSize: 7, lineHeight: 2.5, letterSpacing: '0.3em', color: '#14171c' }}>
            <p style={{ margin: 0 }}>01 · ONE TICKET. ONE ENTRY.</p>
            <p style={{ margin: 0 }}>02 · THE STUB IS TORN ONCE.</p>
            <p style={{ margin: 0 }}>03 · THE STUB OPENS ONE FRAGMENT.</p>
            <p style={{ margin: 0 }}>04 · THE TICKET STAYS WITH YOU.</p>
          </div>

          <div
            style={{
              position: 'absolute', left: 84, right: 84, top: 205, height: 105,
              background: 'rgba(20,23,28,0.82)',
              WebkitMaskImage: `url(${logoUrl})`, maskImage: `url(${logoUrl})`,
              WebkitMaskSize: 'contain', maskSize: 'contain',
              WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center', maskPosition: 'center',
            }}
          />

          <div style={{ position: 'absolute', left: 24, right: 24, top: 341, display: 'grid', gridTemplateColumns: '1fr 1fr', border: '1px solid rgba(20,23,28,0.5)', fontSize: 6, letterSpacing: '0.3em', color: '#14171c' }}>
            <div style={{ borderRight: '1px solid rgba(20,23,28,0.5)', padding: 10 }}>
              <p style={{ margin: 0, opacity: 0.6 }}>NUMBER</p>
              <p style={{ margin: 0, marginTop: 4, fontSize: 9, fontWeight: 600, letterSpacing: '0.12em' }}>{number}</p>
            </div>
            <div style={{ padding: 10, minWidth: 0 }}>
              <p style={{ margin: 0, opacity: 0.6 }}>HOLDER</p>
              <p style={{ margin: 0, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 9, fontWeight: 600, letterSpacing: '0.12em' }}>{holder.toUpperCase()}</p>
            </div>
          </div>

          <div style={{ position: 'absolute', left: 15, right: 15, top: PERF, borderTop: '1px dashed rgba(20,23,28,0.5)' }} />
          <div style={{ position: 'absolute', left: 24, right: 24, top: PERF + 26, textAlign: 'center', color: '#14171c' }}>
            <p style={{ margin: 0, fontSize: 5.5, letterSpacing: '0.4em', opacity: 0.6 }}>STUB CODE</p>
            {code ? (
              <>
                <p style={{ margin: 0, marginTop: 8, fontSize: 17, fontWeight: 700, letterSpacing: '0.22em' }}>{code}</p>
                <p style={{ margin: 0, marginTop: 10, fontSize: 5.5, letterSpacing: '0.3em', opacity: 0.6 }}>REDEEM IN THE FRAGMENT CHANNEL</p>
              </>
            ) : torn && note !== undefined ? (
              <>
                <p style={{ margin: 0, marginTop: 8, fontSize: 12, fontWeight: 700, letterSpacing: '0.22em' }}>COUNTED</p>
                <p style={{ margin: 0, marginTop: 10, fontSize: 5.5, lineHeight: 1.7, letterSpacing: '0.24em', opacity: 0.6 }}>THE FRAGMENT OF THIS COLLECTION IS ALREADY OPEN.<br />THIS STUB ONLY CONFIRMS THE PURCHASE.</p>
              </>
            ) : (
              <>
                <p style={{ margin: 0, marginTop: 8, fontSize: 17, fontWeight: 700, letterSpacing: '0.22em', opacity: 0.35 }}>••••-••••</p>
                <p style={{ margin: 0, marginTop: 10, fontSize: 5.5, letterSpacing: '0.3em', opacity: 0.6 }}>TEAR THE STUB TO READ IT</p>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )

  return (
    <div className={className} style={{ width }}>
      <div style={{ width, height: H * scale, perspective: 1100 }}>
        <div ref={box} onPointerMove={onMove} onPointerLeave={onLeave} style={{ position: 'relative', userSelect: 'none', width: W, height: H, transform: `scale(${scale})`, transformOrigin: 'top left' }}>
          <motion.div style={{ rotateX: rotX, rotateY: rotY, transformStyle: 'preserve-3d', width: W, height: H, position: 'relative' }}>
            {/* upper piece */}
            <div style={{ position: 'absolute', inset: 0, transformStyle: 'preserve-3d' }}>
              {face('front', 'top')}
              {face('back', 'top')}
            </div>
            {/* the stub: falls away when torn */}
            <motion.div
              style={{ position: 'absolute', inset: 0, transformStyle: 'preserve-3d', transformOrigin: `${W}px ${PERF}px` }}
              animate={torn ? { y: 34, x: 8, rotate: 7 } : { y: 0, x: 0, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 90, damping: 11 }}
            >
              {face('front', 'stub')}
              {face('back', 'stub')}
            </motion.div>

            {/* the light that tears the perforation */}
            {!torn && !flipped && (
              <>
                <motion.div style={{ position: 'absolute', pointerEvents: 'none', left: 0, height: 2, top: PERF - 1, width: tearW, background: 'linear-gradient(90deg, rgba(255,255,255,0), #fff)', boxShadow: '0 0 12px 2px rgba(255,255,255,0.8)' }} />
                <motion.div
                  style={{ position: 'absolute', zIndex: 10, width: 24, height: 24, borderRadius: '50%', cursor: 'grab', touchAction: 'none', top: PERF - 12, left: -12, x: tear, background: 'radial-gradient(circle, #fff 0 22%, rgba(255,255,255,0.45) 38%, transparent 70%)', boxShadow: '0 0 14px 4px rgba(255,255,255,0.55)' }}
                  onPointerDown={startTear}
                  onPointerUp={endTear}
                  onPointerCancel={endTear}
                />
              </>
            )}
          </motion.div>
        </div>
      </div>

      <div style={{ marginTop: 20, display: 'flex', gap: 12, fontSize: 10, letterSpacing: '0.35em', fontFamily: MONO }}>
        <button onClick={doFlip} style={BTN}>FLIP</button>
        {torn && !onTear && <button onClick={reset} style={BTN}>RESET</button>}
        {!torn && !flipped && <span style={{ alignSelf: 'center', color: '#555' }}>DRAG THE LIGHT ACROSS THE PERFORATION</span>}
      </div>
    </div>
  )
}
