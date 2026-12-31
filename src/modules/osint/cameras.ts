import type { AppContext } from '@main/core/context';
import { readCapped } from '@main/web/body';
import { openPublic } from '@main/web/open';
import { DeskError } from '@shared/ipc';
import { cameraGroup, CAMERA_GROUPS, type CameraAsk, type CameraGroup, type CameraPage, type LivePiece, type OsintPoint, type Tile } from './contract';
import { isoOf, UA } from './feeds/common';
import { LiveCameras } from './feeds/live';
import { cameraPicture, pictureAllowed, staleShot } from './feeds/roads';

/** The webcams of the world may take a minute the first time: the road cameras do not wait for them. */
const WEB_MS = 5000;
/** A camera that did not answer is not shown on a new wall for this long. */
const SILENT_MS = 3_600_000;
const PICTURE_BYTES = 6_000_000;
/** So many of the nearest cameras are tried at once before one is led to the first of them, and this long at most … */
const TRY = 5;
const TRY_MS = 3000;
const TRY_ROUNDS = 3;
/** … a camera that answered a while ago is not tried again. */
const AWAKE_MS = 900_000;

interface Camera {
  point: OsintPoint;
  group: CameraGroup;
  words: string;
  /** its turn when all the groups are mixed */
  turn: number;
}
type Source = () => Promise<{ at: string; points: OsintPoint[] }>;

/** the same «random» number for the same camera: a wall is a mixture, but not another one each time */
function shuffled(id: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16_777_619);
  return h >>> 0;
}

function afterwards(ms: number, late: () => void): Promise<never> {
  return new Promise((_, fail) => {
    const timer = setTimeout(() => {
      late();
      fail(new Error('not yet'));
    }, ms);
    timer.unref?.();
  });
}

/** Every camera one may look through: the road agencies' own and the webcams whose picture is open to all. */
export class Cameras {
  private made: { key: string; all: Camera[]; waiting: boolean } | null = null;
  /** the pictures and the pages a list names, by the list itself */
  private readonly named = new WeakMap<OsintPoint[], ReadonlySet<string>>();
  /** the order of the wall being looked at: a camera that falls silent does not move the others while pages are turned */
  private wall: { key: string; list: Camera[] } | null = null;
  private readonly silent = new Map<string, number>();
  private readonly awake = new Map<string, number>();
  private readonly video: LiveCameras;

  constructor(
    private readonly ctx: AppContext,
    private readonly roads: Source,
    private readonly webcams: Source,
  ) {
    this.video = new LiveCameras(ctx);
  }

  async page({ from, count, ...ask }: CameraAsk): Promise<CameraPage> {
    const { all, waiting } = await this.every();
    const key = JSON.stringify(ask);
    let list = from > 0 && this.wall?.key === key ? this.wall.list : null;
    if (!list) {
      list = this.choose(all, ask);
      if (ask.near) list = await this.nearestAwake(list);
      // the neighbours of one camera are asked beside the wall and are no wall themselves
      if (!ask.near) this.wall = { key, list };
    }
    const groups = CAMERA_GROUPS.flatMap((id) => {
      const own = all.filter((c) => c.group === id);
      const live = own.filter((c) => c.point.video).length;
      return own.length ? [{ id, count: own.length, live }] : [];
    });
    return { total: list.length, items: list.slice(from, from + count).map((c) => ({ group: c.group, point: c.point })), groups, waiting };
  }

  async live(url: string, after: number): Promise<LivePiece | null> {
    return this.heard(url, await this.video.next(url, after));
  }

  /** A camera's picture from its agency; from anybody else only when one of the lists names this very address. */
  async picture(url: string): Promise<Tile | null> {
    if (pictureAllowed(url)) return this.heard(url, await cameraPicture(this.ctx, url));
    return (await this.names(url)) ? this.heard(url, await this.webcam(url)) : null;
  }

  /** Whether one of our lists of cameras has this picture or this page: the screen can ask for nothing else. */
  async names(url: string): Promise<boolean> {
    for (const list of [this.webcams, this.roads]) {
      const points = await list().then((l) => l.points, () => []);
      const known = this.named.get(points) ?? new Set(points.flatMap((p) => [p.image, p.url].filter(Boolean)));
      this.named.set(points, known);
      if (known.has(url)) return true;
    }
    return false;
  }

  private heard<T>(url: string, answer: T | null): T | null {
    const [is, was] = answer ? [this.awake, this.silent] : [this.silent, this.awake];
    is.set(url, this.ctx.clock.now().getTime());
    was.delete(url);
    return answer;
  }

  private async webcam(url: string): Promise<Tile | null> {
    try {
      const { res } = await openPublic(this.ctx.http, url, { 'user-agent': UA, accept: 'image/*' });
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      if (!/^image\/(?:png|jpeg|jpg|webp|gif)$/.test(type)) return null;
      const { bytes, cut } = await readCapped(res, PICTURE_BYTES);
      const at = isoOf(res.headers.get('last-modified'));
      return cut || staleShot(at, this.ctx.clock.now()) ? null : { data: Buffer.from(bytes).toString('base64'), type, ...(at ? { at } : {}) };
    } catch {
      return null;
    }
  }

  /** The list without those at its beginning that do not answer: a webcam next door may have lost its picture years ago. */
  private async nearestAwake(list: Camera[]): Promise<Camera[]> {
    const now = this.ctx.clock.now().getTime();
    const answers = ({ point: { image, video } }: Camera) => [image, video].some((url) => !!url && now - (this.awake.get(url) ?? Number.NEGATIVE_INFINITY) < AWAKE_MS);
    let rest = list;
    for (let round = 0; round < TRY_ROUNDS && rest.length; round++) {
      const first = rest.slice(0, TRY);
      // a stream is not opened only to look whether it runs
      const asked = first.filter((c) => c.point.image && !c.point.video && !answers(c));
      await Promise.race([Promise.all(asked.map((c) => this.picture(c.point.image))), afterwards(TRY_MS, () => undefined).catch(() => undefined)]);
      const good = first.filter((c) => c.point.video || answers(c));
      rest = rest.slice(TRY);
      if (good.length) return [...good, ...rest];
    }
    return rest;
  }

  private choose(all: Camera[], { group, live, q, near }: Omit<CameraAsk, 'from' | 'count'>): Camera[] {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const now = this.ctx.clock.now().getTime();
    const quiet = (url: string | undefined) => !url || now - (this.silent.get(url) ?? Number.NEGATIVE_INFINITY) < SILENT_MS;
    const list = all.filter((c) => (!group || c.group === group) && (!live || !!c.point.video) && words.every((w) => c.words.includes(w)) && !(quiet(c.point.video) && quiet(c.point.image)));
    if (!near) return list;
    const [lon, lat] = near;
    const k = Math.cos((lat * Math.PI) / 180);
    const far = ({ point: p }: Camera) => (((p.lon - lon + 540) % 360) - 180) ** 2 * k * k + (p.lat - lat) ** 2;
    return list.map((c) => ({ c, d: far(c) })).sort((a, b) => a.d - b.d).map(({ c }) => c);
  }

  private async every(): Promise<NonNullable<Cameras['made']>> {
    let late = false;
    const [roads, webcams] = await Promise.allSettled([this.roads(), Promise.race([this.webcams(), afterwards(WEB_MS, () => (late = true))])]);
    const got = [roads, webcams].flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (!got.length) throw new DeskError('UNAVAILABLE', 'no list of cameras');
    const key = `${late} ${got.map((g) => `${g.points.length} ${g.at}`).join(' · ')}`;
    if (this.made?.key === key) return this.made;
    const own = webcams.status === 'fulfilled' ? webcams.value.points.filter((p) => p.image) : [];
    const byGroup = new Map<CameraGroup, { point: OsintPoint; at: number }[]>();
    for (const point of [...(roads.status === 'fulfilled' ? roads.value.points : []), ...own]) {
      const group = cameraGroup(point.id);
      const list = byGroup.get(group) ?? [];
      list.push({ point, at: shuffled(point.id) });
      byGroup.set(group, list);
    }
    const all = [...byGroup].flatMap(([group, list]) =>
      list.sort((a, b) => a.at - b.at).map(({ point }, turn): Camera => ({ point, group, turn, words: [point.title, group, ...point.facts.map(([, v]) => v)].join(' ').toLowerCase() })),
    );
    all.sort((a, b) => a.turn - b.turn || CAMERA_GROUPS.indexOf(a.group) - CAMERA_GROUPS.indexOf(b.group));
    this.made = { key, all, waiting: late };
    return this.made;
  }
}
