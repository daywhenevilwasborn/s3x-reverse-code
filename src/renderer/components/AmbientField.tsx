import { useEffect, useRef } from 'react';

/**
 * The living background of the whole app (18.11): the far field of the memory galaxy — fine silver dust that barely
 * twinkles and drifts, behind every screen. It replaced the drifting glass discs, which floated over tables and text.
 * A 2D canvas at ~12 fps; it stops when the window is hidden and stands still for reduced motion.
 */
interface Dust {
  x: number;
  y: number;
  r: number;
  a: number;
  tw: number;
  ph: number;
}

export function AmbientField() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let dust: Dust[] = [];
    let w = 0;
    let h = 0;
    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round((w * h) / 4200);
      dust = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * h, r: Math.random() < 0.94 ? 0.5 + Math.random() * 0.5 : 1 + Math.random() * 0.6, a: 0.12 + Math.random() * 0.38, tw: 0.4 + Math.random() * 1.6, ph: Math.random() * 6.28 }));
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(canvas);
    let last = 0;
    let raf = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden || t - last < 80) return;
      last = t;
      ctx.clearRect(0, 0, w, h);
      for (const d of dust) {
        const k = still ? 1 : 0.55 + 0.45 * Math.sin((t / 1000) * d.tw + d.ph);
        if (!still) {
          d.x += 0.02 * d.r;
          if (d.x > w + 2) d.x = -2;
        }
        ctx.globalAlpha = d.a * k;
        ctx.fillStyle = d.r > 1 ? '#f4f7fa' : '#99a2ad';
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={ref} className="ambient" aria-hidden="true" />;
}
