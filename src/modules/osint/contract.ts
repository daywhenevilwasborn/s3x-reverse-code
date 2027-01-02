import { z } from 'zod';
import { defineContract, mutation, NoInput, query } from '@shared/ipc';
import type { PageState } from '@shared/events';
import { zHttpUrl, zId } from '@shared/schemas';
import { LAYER_IDS, type LayerId } from './layers';

/** What a line on a card is called; the words are in `ru.osint.labels`. */
export type CardLabel =
  | 'kind'
  | 'operator'
  | 'speed'
  | 'altitude'
  | 'course'
  | 'registration'
  | 'aircraft'
  | 'magnitude'
  | 'depth'
  | 'level'
  | 'since'
  | 'lasted'
  | 'signal'
  | 'networks'
  | 'city'
  | 'country'
  | 'direction'
  | 'mount'
  | 'maker'
  | 'zone'
  | 'height'
  | 'output'
  | 'pm25'
  | 'pm10'
  | 'mentions'
  | 'site'
  | 'asked'
  | 'total'
  | 'waiting'
  | 'written'
  | 'replied'
  | 'orbit'
  | 'status'
  | 'flags'
  | 'code'
  | 'heat'
  | 'sure'
  | 'lap'
  | 'limit'
  | 'stretch';

/** One mark on the map. `kind` picks its picture and its words (`ru.osint.kinds`), `weight` 0..1 its size. */
export interface OsintPoint {
  id: string;
  lon: number;
  lat: number;
  title: string;
  kind: string;
  weight: number;
  /** when it happened or was heard, ISO */
  at: string | null;
  /** degrees from north: the way a craft goes, or a camera looks */
  course: number | null;
  /** metres a second, for what moves */
  speed: number | null;
  /** the page it can be checked on */
  url: string;
  /** a live picture (a road camera), fetched through `picture` */
  image: string;
  /** live video of a camera, fetched through `live` */
  video?: string;
  facts: [CardLabel, string][];
  /** of a `field` layer or a satellite: what `item` finds it by */
  ref?: number;
}

export interface OsintLine {
  id: string;
  title: string;
  color: string;
  parts: [number, number][][];
}

export interface LayerData {
  id: LayerId;
  /** when the source was asked, ISO */
  at: string;
  points: OsintPoint[];
  lines: OsintLine[];
  /** a part of the source was silent, or the answer was cut */
  partial: boolean;
  /** the last answer of a source that is being asked again right now */
  stale?: boolean;
  /**
   * A `field` layer seen from afar: `CELL` numbers a mark (longitude, latitude, how many places it stands for, `ref` of
   * the weightiest, its kind as a place in `kinds`). `points` then holds only the few weightiest.
   */
  cells?: number[];
  kinds?: string[];
  /** how many places stand in the asked part of the map, and in the whole list */
  total?: number;
  all?: number;
}
export const CELL = 5;

/** One place asked about: all that is known of it, and the way it goes (a satellite). */
export interface LayerItem {
  point: OsintPoint;
  path: [number, number][][];
}

/** How a layer stands without asking its source again. */
export interface LayerState {
  id: LayerId;
  count: number | null;
  at: string | null;
  error: string | null;
}

export const TILE_KINDS = ['street', 'day', 'night', 'relief', 'radar'] as const;
export type TileKind = (typeof TILE_KINDS)[number];

export interface Tile {
  /** base64 */
  data: string;
  type: string;
  /** when a camera took it, ISO */
  at?: string;
}

/** What comes next of a camera's video, in base64: a short fresh clip, or the pieces of a stream that never ends. */
export type LivePiece =
  | { kind: 'clip'; type: string; data: string; /** when it was filmed, ISO */ at: string | null }
  | {
      kind: 'stream';
      /** what the browser is told it plays */
      type: string;
      /** another word here = the camera was started anew, and the pieces no longer fit the old ones */
      run: string;
      start: boolean;
      init: string | null;
      parts: string[];
      /** the number of the last piece: the next asking begins after it */
      next: number;
      /** ask again after this long, ms */
      wait: number;
    };

/** Whose cameras they are; the words are in `ru.osint.cams.groups`. */
export const CAMERA_GROUPS = ['london', 'iowa', 'delaware', 'web', 'lithuania', 'finland', 'tyrol', 'spain', 'iceland', 'toronto', 'washington', 'seattle', 'oregon', 'columbia', 'calgary', 'austin', 'california', 'hongkong', 'zealand', 'sydney'] as const;
export type CameraGroup = (typeof CAMERA_GROUPS)[number];
/** the first letters of a road camera's id name its agency; what has none of them is a webcam of the open map */
const GROUP_OF: Record<string, CameraGroup> = { tfl: 'london', ca: 'california', ia: 'iowa', dlw: 'delaware', fi: 'finland', es: 'spain', is: 'iceland', hk: 'hongkong', nz: 'zealand', au: 'sydney', lt: 'lithuania', bz: 'tyrol', tor: 'toronto', wa: 'washington', sea: 'seattle', or: 'oregon', bc: 'columbia', yyc: 'calgary', atx: 'austin' };
export const cameraGroup = (id: string): CameraGroup => GROUP_OF[/^([a-z]+)-/.exec(id)?.[1] ?? ''] ?? 'web';

/** One page of the wall of cameras. */
export interface CameraPage {
  total: number;
  items: { group: CameraGroup; point: OsintPoint }[];
  /** every group with cameras in it, whatever was asked */
  groups: { id: CameraGroup; count: number; live: number }[];
  /** a list is still being read from its source: ask again in a while */
  waiting: boolean;
}

export interface Place {
  title: string;
  lon: number;
  lat: number;
  /** west, south, east, north */
  box: [number, number, number, number] | null;
}

/** One line of «Сейчас»: something big that is happening, from the layers that watch the whole planet. */
export interface NowItem {
  layer: LayerId;
  point: OsintPoint;
  /** 0..1 how much it matters among the others */
  rank: number;
}

export const CASE_KINDS = ['site', 'company', 'name', 'person'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];
export type Tone = 'good' | 'info' | 'warn' | 'bad';

/** What was found out; the words for `key` are in `ru.osint.facts`. */
export interface CaseFact {
  key: string;
  value: string;
  source: string;
  /** where the owner can check it himself */
  url: string;
  /** what a dossier can be made on from here: a register number or a site */
  look?: string;
}

/** What the facts mean, decided by code; the words are in `ru.osint.flags`. */
export interface CaseFlag {
  key: string;
  tone: Tone;
  arg: string;
}

export interface CaseRow {
  id: number;
  query: string;
  kind: CaseKind;
  title: string;
  lon: number | null;
  lat: number | null;
  note: string;
  flags: CaseFlag[];
  createdAt: string;
  checkedAt: string;
}

export interface CaseFull extends CaseRow {
  facts: CaseFact[];
  /** the orders and vacancies it was made for, the newest first */
  ads: { url: string; title: string }[];
  /** sources that did not answer: not known is not the same as nothing there */
  silent: string[];
}

/** Where a clue to a firm was found: a number, a site or a mail address in the ad, a register of firms, the search, an address that is the name itself. */
export type FirmWhy = 'number' | 'site' | 'mail' | 'register' | 'web' | 'address';

/** One of the firms an ad may belong to. */
export interface FirmChoice {
  query: string;
  title: string;
  why: FirmWhy;
  /** where the owner can look before he says yes; '' = there is nothing to open */
  url: string;
}

export interface FirmAnswer {
  /** the dossier, when it was clear whose the ad is */
  found: CaseRow | null;
  title: string;
  firm: string;
  /** the ad's own address; '' = there was none */
  url: string;
  choices: FirmChoice[];
  /** the board lets only a browser in: the owner puts the words of the ad in himself */
  closed: boolean;
  /** the search did not answer: few or no choices do not mean there are none */
  silent: boolean;
}

/** An order with a firm to check; `case` = what was found out already. */
export interface FirmMark {
  gigId: number;
  case: CaseRow | null;
}

const zFirmAsk = z
  .object({
    gigId: zId.optional(),
    /** a link to an ad, its words, a site, a number or a name */
    text: z.string().trim().min(2).max(20_000).optional(),
    /** the ad the words were copied from by hand */
    url: zHttpUrl.optional(),
  })
  .refine((a) => a.gigId !== undefined || a.text !== undefined);
export type FirmAsk = z.infer<typeof zFirmAsk>;

const zBox = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90), z.number().min(-180).max(180), z.number().min(-90).max(90)]);

const zCameraAsk = z.object({
  group: z.enum(CAMERA_GROUPS).nullable(),
  /** only those with moving video */
  live: z.boolean(),
  q: z.string().trim().max(80),
  /** longitude and latitude: the nearest first */
  near: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).nullable(),
  from: z.number().int().min(0),
  count: z.number().int().min(1).max(24),
});
export type CameraAsk = z.infer<typeof zCameraAsk>;

export const osintContract = defineContract('osint', {
  states: query(NoInput).returns<LayerState[]>(),
  /** A layer's points. A `field` layer needs the box on the screen and the zoom. */
  layer: query(z.object({ id: z.enum(LAYER_IDS), box: zBox.optional(), zoom: z.number().min(0).max(24).optional() })).returns<LayerData>(),
  /** One mark of a `field` layer: `of` = the `at` of the answer it came with. */
  item: query(z.object({ id: z.enum(LAYER_IDS), ref: z.number().int().min(0), of: z.string().max(40) })).returns<LayerItem | null>(),
  now: query(NoInput).returns<NowItem[]>(),
  tile: query(z.object({ kind: z.enum(TILE_KINDS), z: z.number().int().min(0).max(14), x: z.number().int().min(0), y: z.number().int().min(0) })).returns<Tile | null>(),
  /** Letters for the map's labels: a font and a range of 256 characters. */
  glyphs: query(z.object({ font: z.string().regex(/^[A-Za-z ]{3,40}$/), range: z.string().regex(/^\d{1,5}-\d{1,5}$/) })).returns<Tile | null>(),
  /** The newest picture of a camera; only from the addresses the lists of cameras themselves name. */
  picture: query(z.object({ url: zHttpUrl })).returns<Tile | null>(),
  /** The next pieces of a camera's video, after piece number `after` (-1 = the newest); null = it is silent. */
  live: query(z.object({ url: zHttpUrl, after: z.number().int().min(-1) })).returns<LivePiece | null>(),
  cameras: query(zCameraAsk).returns<CameraPage>(),
  /** Opens the page of a camera's owner on the card; only a page the lists of cameras name. null = there is no window to show it in. */
  siteOpen: mutation(z.object({ url: zHttpUrl })).returns<PageState | null>(),
  siteBounds: mutation(z.object({ rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).nullable() })).returns<void>(),
  siteNav: mutation(z.object({ action: z.enum(['back', 'forward', 'reload', 'close', 'whole', 'picture']) })).returns<void>(),
  /** The page did not open for the owner: it is looked at again, and taken off the map when it is gone. */
  siteLost: mutation(z.object({ url: zHttpUrl })).returns<void>(),
  places: query(z.object({ q: z.string().trim().min(2).max(160) })).returns<Place[]>(),

  cases: query(NoInput).returns<CaseRow[]>(),
  openCase: query(z.object({ id: zId })).returns<CaseFull>(),
  /** Looks a site, a company number or a name up in the open registers and keeps what was found. */
  investigate: mutation(z.object({ query: z.string().trim().min(2).max(200) })).returns<CaseFull>(),
  /** The public and working trail of a person: a nick, a link to a profile, or a name. A mail or a phone only as the person opened it. */
  person: mutation(z.object({ query: z.string().trim().min(2).max(200) })).returns<CaseFull>(),
  recheck: mutation(z.object({ id: zId })).returns<CaseFull>(),
  /** The orders of a list whose firm can be checked, and what is known of it. */
  firms: query(z.object({ gigIds: z.array(zId).max(500) })).returns<FirmMark[]>(),
  /** Finds out whose an order or an ad is, and makes the dossier when that is clear. */
  askFirm: mutation(zFirmAsk).returns<FirmAnswer>(),
  /** The owner chose one of the firms: the dossier is made and kept with the ad. */
  pickFirm: mutation(z.object({ query: z.string().trim().min(2).max(200), gigId: zId.optional(), url: zHttpUrl.optional(), title: z.string().max(300).optional() })).returns<CaseRow>(),
  note: mutation(z.object({ id: zId, note: z.string().max(4000) })).returns<void>(),
  remove: mutation(z.object({ id: zId })).returns<void>(),
});
