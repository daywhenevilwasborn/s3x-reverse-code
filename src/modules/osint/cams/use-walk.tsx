import { useState } from 'react';
import { api } from '@renderer/lib/api';
import { useQuery } from '@renderer/lib/use-query';
import { osintContract, type CameraPage, type OsintPoint } from '../contract';

const osint = api(osintContract);
export type Camera = CameraPage['items'][number];

/** so many of the nearest are known at once: a walk may turn around in a place full of cameras */
const AROUND = 24;

/** From camera to camera: the nearest one not seen yet is the next, and the way back is remembered. */
export function useWalk(here: Camera | null, live: boolean, go: (c: Camera) => void) {
  const [trail, setTrail] = useState<Camera[]>([]);
  const at = here && (here.point.image || here.point.video) ? here : null;
  const q = useQuery<CameraPage | null>(
    () => (at ? osint.cameras({ group: null, live, q: '', near: [at.point.lon, at.point.lat], from: 0, count: AROUND }) : Promise.resolve(null)),
    [at?.point.id, live],
  );
  const near = at && !q.loading ? (q.data?.items ?? []).filter((c) => c.point.id !== at.point.id) : [];
  const seen = (p: OsintPoint) => trail.some((c) => c.point.id === p.id);
  const next = near.find((c) => !seen(c.point)) ?? near[0] ?? null;
  const step = (to: Camera) => {
    if (at) setTrail([...trail.filter((c) => c.point.id !== to.point.id), at].slice(-60));
    go(to);
  };
  const last = trail.at(-1);
  return {
    near,
    step,
    next: next && (() => step(next)),
    back: last ? () => (setTrail(trail.slice(0, -1)), go(last)) : null,
  };
}
