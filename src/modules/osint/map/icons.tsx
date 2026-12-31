import { LAYERS, type LayerId } from '../layers';

/** The little pictures of the marks, drawn here: a craft points up (north) and is turned by the map along its course. */
export const SHAPES = ['plane', 'ship', 'station', 'camera', 'plate', 'mast', 'bolt', 'base', 'server', 'landing', 'outage', 'fire', 'storm', 'water', 'peak', 'dry', 'news', 'case', 'field', 'orbiter', 'lens', 'gauge', 'dot'] as const;
export type Shape = (typeof SHAPES)[number];

const SHAPE_OF: Partial<Record<LayerId, Shape>> = {
  air: 'plane',
  mil: 'plane',
  ships: 'ship',
  station: 'station',
  sats: 'orbiter',
  airports: 'field',
  webcams: 'lens',
  fires: 'fire',
  roadcams: 'camera',
  cams: 'camera',
  plates: 'plate',
  radars: 'gauge',
  masts: 'mast',
  power: 'bolt',
  bases: 'base',
  datacenters: 'server',
  cables: 'landing',
  outages: 'outage',
  unrest: 'news',
  cases: 'case',
};
const DISASTER: Record<string, Shape> = { fire: 'fire', storm: 'storm', dust: 'storm', flood: 'water', tsunami: 'water', volcano: 'peak', landslide: 'peak', drought: 'dry' };

/** What a mark is drawn with; null = a plain circle whose size says how much. */
export const shapeOf = (layer: LayerId, kind: string): Shape | null => (layer === 'disasters' ? (DISASTER[kind] ?? null) : (SHAPE_OF[layer] ?? null));

/** colours that say more than the layer's own */
const KIND_COLOR: Record<string, string> = { webpage: '#6f9f92', section: '#e8cf6a', redlight: '#e2575c', crossing: '#e2875c', solar: '#e8cf6a', wind: '#9fd3e8', hydro: '#5f9ad1', nuclear: '#b6e34f', coal: '#8d8478', gas: '#d9924f', oil: '#b07a56', bio: '#7fae6a', geothermal: '#d9774f', battery: '#b79be6', starlink: '#8fa3b8', network: '#7fb7d9', navigation: '#d9b36a', satellite: '#e8ecf1', heliport: '#6d7c92', strip: '#7f91ad', seaplane: '#6fb3ad', airport: '#dfe8f6', emergency: '#ff5a5f', private: '#d9b36a', ground: '#5d6874', tanker: '#c98a5a', passenger: '#9fc6e6', cargo: '#6fb3ad', fishing: '#8c929c', fire: '#ea7a45', volcano: '#ea7a45', storm: '#9fb4d9', dust: '#c7ab7d', flood: '#5f9ad1', tsunami: '#5f9ad1', drought: '#c9a24f', landslide: '#a78d72', substation: '#a4935c', clean: '#5f9e88', fair: '#b9b06a', poor: '#d9924f', bad: '#d1555b', 'case-bad': '#d1555b', protest: '#d9b36a', attack: '#d1555b', fight: '#e07fa0', massacre: '#d1555b' };
const LAYER_COLOR = Object.fromEntries(LAYERS.map((l) => [l.id, l.color])) as Record<LayerId, string>;
export const colorOf = (layer: LayerId, kind: string): string => KIND_COLOR[kind] ?? LAYER_COLOR[layer];

const SIZE = 48;
/** the picture is drawn at twice its size on the map */
export const ICON_RATIO = 2;

const path = (g: CanvasRenderingContext2D, pts: number[]) => {
  g.beginPath();
  for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i]!, pts[i + 1]!);
  g.closePath();
};

/** Every shape is drawn in a 48×48 square around its middle: a dark edge first, so it reads on any ground. */
const DRAW: Record<Shape, (g: CanvasRenderingContext2D) => void> = {
  plane: (g) => path(g, [24, 5, 26.5, 9, 27, 18, 42, 27, 42, 30.5, 27, 26, 26.3, 36, 31, 40, 31, 42.5, 24, 40.6, 17, 42.5, 17, 40, 21.7, 36, 21, 26, 6, 30.5, 6, 27, 21, 18, 21.5, 9]),
  ship: (g) => path(g, [24, 6, 30, 16, 30, 40, 18, 40, 18, 16]),
  station: (g) => {
    g.beginPath();
    g.rect(20, 14, 8, 20);
    g.rect(5, 17, 12, 14);
    g.rect(31, 17, 12, 14);
  },
  camera: (g) => {
    path(g, [8, 15, 32, 15, 32, 33, 8, 33]);
    g.moveTo(34, 22);
    g.lineTo(42, 16);
    g.lineTo(42, 32);
    g.lineTo(34, 26);
    g.closePath();
  },
  plate: (g) => {
    g.beginPath();
    g.roundRect(6, 15, 36, 18, 4);
  },
  mast: (g) => path(g, [24, 6, 27, 16, 34, 42, 28, 42, 24, 27, 20, 42, 14, 42, 21, 16]),
  bolt: (g) => path(g, [27, 5, 12, 27, 22, 27, 19, 43, 36, 20, 26, 20]),
  base: (g) => path(g, [24, 6, 29, 18, 42, 18.5, 31.5, 26.5, 35.5, 39.5, 24, 31.5, 12.5, 39.5, 16.5, 26.5, 6, 18.5, 19, 18]),
  server: (g) => {
    g.beginPath();
    g.rect(11, 9, 26, 8);
    g.rect(11, 20, 26, 8);
    g.rect(11, 31, 26, 8);
  },
  landing: (g) => {
    g.beginPath();
    g.arc(24, 24, 7, 0, Math.PI * 2);
  },
  outage: (g) => {
    g.beginPath();
    g.arc(24, 24, 16, 0, Math.PI * 2);
    g.moveTo(33, 24);
    g.arc(24, 24, 9, 0, Math.PI * 2, true);
  },
  fire: (g) => {
    g.beginPath();
    g.moveTo(25, 5);
    g.bezierCurveTo(27, 14, 38, 18, 38, 30);
    g.bezierCurveTo(38, 38, 32, 43, 24, 43);
    g.bezierCurveTo(16, 43, 10, 38, 10, 30);
    g.bezierCurveTo(10, 23, 15, 20, 17, 15);
    g.bezierCurveTo(19, 19, 20, 21, 21, 22);
    g.bezierCurveTo(24, 17, 25, 11, 25, 5);
    g.closePath();
  },
  storm: (g) => {
    g.beginPath();
    g.moveTo(40, 9);
    g.bezierCurveTo(24, 5, 9, 12, 10, 26);
    g.bezierCurveTo(11, 34, 18, 36, 21, 35);
    g.bezierCurveTo(15, 40, 10, 40, 8, 39);
    g.bezierCurveTo(24, 43, 39, 36, 38, 22);
    g.bezierCurveTo(37, 14, 30, 12, 27, 13);
    g.bezierCurveTo(33, 8, 38, 8, 40, 9);
    g.closePath();
  },
  water: (g) => {
    g.beginPath();
    g.moveTo(24, 5);
    g.bezierCurveTo(30, 16, 38, 22, 38, 30);
    g.arc(24, 30, 14, 0, Math.PI);
    g.bezierCurveTo(10, 22, 18, 16, 24, 5);
    g.closePath();
  },
  peak: (g) => path(g, [18, 10, 30, 10, 44, 40, 4, 40]),
  dry: (g) => path(g, [24, 6, 42, 24, 24, 42, 6, 24]),
  news: (g) => path(g, [24, 7, 43, 40, 5, 40]),
  case: (g) => {
    g.beginPath();
    g.moveTo(24, 5);
    g.lineTo(40, 14);
    g.lineTo(40, 34);
    g.lineTo(24, 43);
    g.lineTo(8, 34);
    g.lineTo(8, 14);
    g.closePath();
  },
  field: (g) => {
    g.beginPath();
    g.rect(20, 6, 8, 36);
    g.rect(8, 21, 32, 6);
  },
  orbiter: (g) => {
    g.beginPath();
    g.rect(19, 17, 10, 14);
    g.rect(5, 20, 11, 8);
    g.rect(32, 20, 11, 8);
  },
  lens: (g) => {
    g.beginPath();
    g.arc(24, 24, 15, 0, Math.PI * 2);
    g.moveTo(31, 24);
    g.arc(24, 24, 7, 0, Math.PI * 2, true);
  },
  gauge: (g) => {
    g.beginPath();
    g.arc(24, 30, 17, Math.PI, 0);
    g.lineTo(34, 30);
    g.arc(24, 30, 10, 0, Math.PI, true);
    g.closePath();
    g.moveTo(21, 34);
    g.lineTo(33, 14);
    g.lineTo(27, 36);
    g.closePath();
  },
  dot: (g) => {
    g.beginPath();
    g.arc(24, 24, 10, 0, Math.PI * 2);
  },
};

export const iconName = (shape: Shape, color: string): string => `${shape} ${color}`;

/** Draws the picture a mark asked for by its name («plane #cfd8e3»); null when the name is not one of ours. */
export function drawIcon(name: string): ImageData | null {
  const [shape, color] = name.split(' ') as [Shape, string | undefined];
  if (!SHAPES.includes(shape) || !color) return null;
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.lineJoin = 'round';
  DRAW[shape](g);
  g.lineWidth = 5;
  g.strokeStyle = 'rgba(2,3,5,0.92)';
  g.stroke();
  g.fillStyle = color;
  g.fill('evenodd');
  return g.getImageData(0, 0, SIZE, SIZE);
}
