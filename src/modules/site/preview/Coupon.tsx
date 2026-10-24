import { useState } from 'react'
import { passBars } from './bars'

// A coupon is paper, not foil: a till receipt. That keeps it apart from the ticket (holographic, an event)
// and from the pass (plastic, a person). Each coupon is printed on one of a few stocks, so a drawer of
// them reads as a collection of receipts rather than a list of codes.

export type CouponStock = 'thermal' | 'carbon' | 'kraft'

const STOCKS: Record<CouponStock, { paper: string; ink: string; soft: string; head: string; shadow: string }> = {
  thermal: { paper: '#eceae4', ink: '#17181b', soft: 'rgba(23,24,27,0.5)', head: 'S3X://SYSTEM', shadow: 'rgba(0,0,0,0.55)' },
  carbon: { paper: '#c9d0e4', ink: '#232a55', soft: 'rgba(35,42,85,0.55)', head: 'DUPLICATE COPY', shadow: 'rgba(0,0,0,0.55)' },
  kraft: { paper: '#c9ad85', ink: '#2b1d0e', soft: 'rgba(43,29,14,0.55)', head: 'RETURN SLIP', shadow: 'rgba(0,0,0,0.55)' },
}

const MONO = '"Courier New", ui-monospace, "SF Mono", Menlo, Consolas, monospace'
const W = 220
const TOOTH = 7

// a torn / pinked edge, drawn once for the top and the bottom
function edge(side: 'top' | 'bottom', h: number) {
  const n = Math.floor(W / TOOTH)
  const pts: string[] = []
  for (let i = 0; i <= n; i++) {
    const x = (i / n) * 100
    const up = i % 2 === 0
    const y = side === 'top' ? (up ? 0 : TOOTH * 0.55) : h - (up ? 0 : TOOTH * 0.55)
    pts.push(`${x}% ${y}px`)
  }
  return pts
}

export default function Coupon({
  stock = 'thermal',
  title,
  detail,
  code,
  until,
  number,
  used = false,
  className = '',
}: {
  stock?: CouponStock
  title: string // "-15% ON THE NEXT ORDER"
  detail?: string
  code: string
  until: string
  number: string
  used?: boolean
  className?: string
}) {
  const s = STOCKS[stock]
  const [peeled, setPeeled] = useState(false)
  const H = 330
  const clip = `polygon(${edge('top', H).join(',')},${edge('bottom', H).reverse().join(',')})`
  const bars = passBars(code)
  const total = bars.reduce((a, b) => a + b + 1, 0)
  let x = 0

  return (
    <div className={className} style={{ width: W, filter: `drop-shadow(0 14px 18px ${s.shadow})`, fontFamily: MONO }}>
      <div
        onClick={() => setPeeled((v) => !v)}
        style={{ position: 'relative', width: W, height: H, background: s.paper, clipPath: clip, color: s.ink, cursor: 'pointer', userSelect: 'none', transform: 'rotate(-1.2deg)' }}
      >
        <div style={{ position: 'absolute', inset: 0, opacity: 0.35, mixBlendMode: 'multiply', backgroundImage: 'repeating-linear-gradient(0deg, rgba(0,0,0,0.06) 0 1px, transparent 1px 3px)' }} />
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(100deg, rgba(255,255,255,0.35), transparent 30%, transparent 70%, rgba(0,0,0,0.08))' }} />

        {used && (
          <div style={{ position: 'absolute', left: 28, top: 118, zIndex: 2, transform: 'rotate(-14deg)', border: `2px solid ${s.ink}`, padding: '5px 14px', fontSize: 17, fontWeight: 700, letterSpacing: '0.3em', color: s.ink, opacity: 0.8 }}>
            USED
          </div>
        )}
        <div style={{ position: 'absolute', left: 18, right: 18, top: 20, textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: '0.22em' }}>{s.head}</p>
          <p style={{ margin: '4px 0 0', fontSize: 7.5, letterSpacing: '0.28em', color: s.soft }}>SACRUM EXO XIRATH · COUPON</p>
        </div>

        <div style={{ position: 'absolute', left: 18, right: 18, top: 62, borderTop: `1px dashed ${s.soft}` }} />

        <div style={{ position: 'absolute', left: 18, right: 18, top: 74 }}>
          <p style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.15, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{title}</p>
          {detail && <p style={{ margin: '8px 0 0', fontSize: 8, lineHeight: 1.7, letterSpacing: '0.14em', color: s.soft, textTransform: 'uppercase' }}>{detail}</p>}
        </div>

        <div style={{ position: 'absolute', left: 18, right: 18, top: 196, borderTop: `1px dashed ${s.soft}` }} />

        <div style={{ position: 'absolute', left: 18, right: 18, top: 206, fontSize: 8, lineHeight: 2, letterSpacing: '0.14em' }}>
          <p style={{ margin: 0, display: 'flex', justifyContent: 'space-between' }}><span style={{ color: s.soft }}>NO.</span><span>{number}</span></p>
          <p style={{ margin: 0, display: 'flex', justifyContent: 'space-between' }}><span style={{ color: s.soft }}>VALID UNTIL</span><span>{until}</span></p>
          <p style={{ margin: 0, display: 'flex', justifyContent: 'space-between' }}><span style={{ color: s.soft }}>USES</span><span>ONE</span></p>
        </div>

        <div style={{ position: 'absolute', left: 18, right: 18, top: 262, textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 15, fontWeight: 700, letterSpacing: '0.2em', filter: peeled && !used ? 'none' : 'blur(5px)', transition: 'filter 0.35s' }}>{code}</p>
          <p style={{ margin: '3px 0 7px', fontSize: 6.5, letterSpacing: '0.3em', color: s.soft }}>{peeled ? 'SAY IT AT THE CHECKOUT' : 'TOUCH TO READ'}</p>
          <svg width="100%" height="16" viewBox={`0 0 ${total} 10`} preserveAspectRatio="none" aria-hidden>
            {bars.map((w, i) => {
              const r = <rect key={i} x={x} y="0" width={w} height="10" fill={s.ink} />
              x += w + 1
              return r
            })}
          </svg>
        </div>
      </div>
    </div>
  )
}
