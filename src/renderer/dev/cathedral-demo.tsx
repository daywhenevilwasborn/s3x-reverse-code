import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { AgentInfo, Department } from '@modules/agents/contract';
import { Cathedral } from '@modules/agents/cathedral/Cathedral';

// Dev-only: the cathedral with made-up agents, to look at it outside the app.
const plan: Array<[Department, number]> = [['core', 3], ['research', 3], ['content', 2], ['creative', 3], ['build', 3], ['clients', 2], ['analytics', 2], ['guard', 3], ['mail-us', 2], ['mail-pl', 1]];
let id = 0;
const list = plan.flatMap(([department, n]) =>
  Array.from({ length: n }, () => {
    id += 1;
    return { id, slug: id === 1 ? 'llivel' : id === 2 ? 'eye' : `a${id}`, name: id === 1 ? 'Лливель' : id === 2 ? 'Глаз' : `Агент ${id}`, department, running: id % 5 === 0 ? 1 : 0, waiting: id % 7 === 0 ? 1 : 0 } as unknown as AgentInfo;
  }),
);
function Demo() {
  const [sel, setSel] = useState<number | null>(null);
  return <Cathedral list={list} busy={new Set()} selected={sel} paused={false} onPick={setSel} />;
}
const qp = new URLSearchParams(location.search).get('q');
if (qp) localStorage.setItem('reverse.cathedral.quality', qp);
createRoot(document.getElementById('root')!).render(<Demo />);

let frames = 0;
const count = () => {
  frames += 1;
  requestAnimationFrame(count);
};
requestAnimationFrame(count);
setTimeout(() => {
  frames = 0;
  setTimeout(() => console.log(`fps ${frames / 3}`), 3000);
}, 3000);

// ?shot=core|player|walk|aisle points the camera for screenshots
const shot = new URLSearchParams(location.search).get('shot');
setTimeout(() => {
  const w = (window as unknown as { __cathedral?: import('@modules/agents/cathedral/world').CathedralWorld }).__cathedral;
  if (!w || !shot) return;
  if (shot === 'core') {
    w.camera.position.set(4, 7, 19);
    w.controls.target.set(0, 3, 6);
  } else if (shot === 'player') w.focusPlayer();
  else if (shot === 'aisle') {
    w.camera.position.set(-20, 9, 30);
    w.controls.target.set(-38, 5, 0);
  } else if (shot === 'station') {
    w.camera.position.set(-14, 3.2, 14);
    w.controls.target.set(-26, 2, 6);
  } else if (shot === 'low') {
    w.camera.position.set(0, 2.4, 30);
    w.controls.target.set(0, 6, -10);
  } else if (shot === 'up') {
    w.camera.position.set(6, 4, 14);
    w.controls.target.set(0, 20, 0);
  } else if (shot === 'walk') {
    w.setKeys({ f: true, b: false, l: false, r: false, run: false });
    setTimeout(() => w.setKeys({ f: false, b: false, l: false, r: false, run: false }), 2500);
  }
}, 1500);
