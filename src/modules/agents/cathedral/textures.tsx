import * as THREE from 'three';
import { tr } from '@renderer/i18n/language';

// The cathedral's textures, all drawn on a canvas in code: marble, the department banners, floating labels, glows and
// the hologram of a station; and a seeded random so the same world comes out every time.
// (.tsx although it has no JSX: in src/modules plain .ts files are type-checked as main-process code, without the DOM.)

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Seeded random so the cathedral looks the same on every open. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Dark marble: smoky veins over near-black, and the square tile seams of the floor in faint gold. */
export function marbleTexture(): THREE.CanvasTexture {
  const r = rng(7);
  const t = canvasTexture(1024, 1024, (g) => {
    g.fillStyle = '#1a1620';
    g.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 140; i++) {
      g.strokeStyle = `rgba(${150 + r() * 60},${140 + r() * 50},${170 + r() * 50},${0.03 + r() * 0.07})`;
      g.lineWidth = 0.5 + r() * 2.2;
      g.beginPath();
      let x = r() * 1024;
      let y = r() * 1024;
      g.moveTo(x, y);
      for (let k = 0; k < 9; k++) {
        x += (r() - 0.5) * 180;
        y += (r() - 0.3) * 140;
        g.lineTo(x, y);
      }
      g.stroke();
    }
    g.strokeStyle = 'rgba(201,164,106,0.22)';
    g.lineWidth = 2;
    for (let i = 0; i <= 4; i++) {
      g.beginPath();
      g.moveTo(i * 256, 0);
      g.lineTo(i * 256, 1024);
      g.moveTo(0, i * 256);
      g.lineTo(1024, i * 256);
      g.stroke();
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(14, 14);
  return t;
}

/** A label that floats above a station: the department name, spaced capitals, like the reference's HUD type. */
export function labelSprite(text: string, sub?: string): THREE.Sprite {
  const t = canvasTexture(1024, 192, (g) => {
    g.textAlign = 'center';
    g.fillStyle = 'rgba(232,236,241,0.92)';
    g.font = '500 64px "Cormorant Garamond", Georgia, serif';
    g.fillText(tr(text).toUpperCase().split('').join(' '), 512, 86);
    if (sub) {
      g.fillStyle = 'rgba(153,162,173,0.85)';
      g.font = '400 30px ui-monospace, Consolas, monospace';
      g.fillText(tr(sub), 512, 150);
    }
  });
  const m = new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, fog: true });
  const s = new THREE.Sprite(m);
  s.scale.set(12, 2.25, 1);
  return s;
}

/** Banner cloth with a sigil, the violet velvet of the reference. */
export function bannerTexture(sigil: 'spade' | 'diamond' | 'lily'): THREE.CanvasTexture {
  return canvasTexture(256, 768, (g) => {
    const grd = g.createLinearGradient(0, 0, 256, 0);
    grd.addColorStop(0, '#1d0b29');
    grd.addColorStop(0.5, '#3d1a55');
    grd.addColorStop(1, '#1d0b29');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 768);
    g.strokeStyle = 'rgba(201,164,106,0.7)';
    g.lineWidth = 3;
    g.strokeRect(14, 14, 228, 740);
    g.fillStyle = 'rgba(214,180,120,0.9)';
    g.strokeStyle = 'rgba(214,180,120,0.9)';
    g.save();
    g.translate(128, 300);
    if (sigil === 'diamond') {
      g.lineWidth = 6;
      g.beginPath();
      g.moveTo(0, -90);
      g.lineTo(55, 0);
      g.lineTo(0, 90);
      g.lineTo(-55, 0);
      g.closePath();
      g.stroke();
      g.beginPath();
      g.moveTo(0, -40);
      g.lineTo(22, 0);
      g.lineTo(0, 40);
      g.lineTo(-22, 0);
      g.closePath();
      g.fill();
    } else {
      g.font = '180px Georgia, serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(sigil === 'spade' ? '♠' : '⚜', 0, 0);
    }
    g.restore();
    // the swallowtail end
    g.globalCompositeOperation = 'destination-out';
    g.beginPath();
    g.moveTo(0, 768);
    g.lineTo(128, 700);
    g.lineTo(256, 768);
    g.closePath();
    g.fill();
  });
}

/** Soft radial glow for light shafts, candle halos and the rose window. */
export function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  return canvasTexture(256, 256, (g) => {
    const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grd.addColorStop(0, inner);
    grd.addColorStop(1, outer);
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 256);
  });
}

/** The hologram the reference shows over a desk: a compass star in a thin frame. */
export function holoTexture(): THREE.CanvasTexture {
  return canvasTexture(512, 320, (g) => {
    g.strokeStyle = 'rgba(170,200,255,0.8)';
    g.lineWidth = 2;
    g.strokeRect(8, 8, 496, 304);
    g.strokeStyle = 'rgba(170,200,255,0.35)';
    for (let i = 0; i < 6; i++) {
      g.beginPath();
      g.moveTo(30, 40 + i * 12);
      g.lineTo(160 - i * 14, 40 + i * 12);
      g.stroke();
    }
    g.translate(300, 160);
    g.strokeStyle = 'rgba(200,220,255,0.9)';
    g.beginPath();
    g.arc(0, 0, 70, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = 'rgba(220,235,255,0.95)';
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const rr = i % 2 ? 16 : 62;
      g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    g.closePath();
    g.fill();
  });
}
