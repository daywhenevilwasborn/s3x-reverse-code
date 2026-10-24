import { useMemo } from 'react';
import QRCode from 'qrcode';

/** A scannable QR drawn as a chrome plate with rounded modules (same look as the site's pass). */
export default function ProfileQR({ url, size = 96, className = '' }: { url: string; size?: number; className?: string }) {
  const { n, cells } = useMemo(() => {
    const q = QRCode.create(url, { errorCorrectionLevel: 'M' });
    const size = q.modules.size;
    const list: [number, number][] = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (q.modules.get(x, y)) list.push([x, y]);
    return { n: size, cells: list };
  }, [url]);

  const quiet = 4;
  const total = n + quiet * 2;
  const inFinder = (x: number, y: number) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  const finders: [number, number][] = [[0, 0], [n - 7, 0], [0, n - 7]];

  return (
    <svg className={className} width={size} height={size} viewBox={`0 0 ${total} ${total}`} role="img" aria-label="QR" shapeRendering="geometricPrecision">
      <defs>
        <linearGradient id="qrplate" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#eef1f5" />
          <stop offset="0.55" stopColor="#c9d0d9" />
          <stop offset="1" stopColor="#e3e7ec" />
        </linearGradient>
      </defs>
      <rect width={total} height={total} rx={1.4} fill="url(#qrplate)" />
      <g transform={`translate(${quiet} ${quiet})`} fill="#0a0c10">
        {cells
          .filter(([x, y]) => !inFinder(x, y))
          .map(([x, y]) => (
            <rect key={`${x}-${y}`} x={x + 0.06} y={y + 0.06} width={0.88} height={0.88} rx={0.3} />
          ))}
        {finders.map(([fx, fy]) => (
          <g key={`${fx}-${fy}`}>
            <rect x={fx + 0.5} y={fy + 0.5} width={6} height={6} rx={1.7} fill="none" stroke="#0a0c10" strokeWidth={1} />
            <rect x={fx + 2} y={fy + 2} width={3} height={3} rx={0.9} />
          </g>
        ))}
      </g>
    </svg>
  );
}
