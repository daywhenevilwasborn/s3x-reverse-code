import type { ExpressionSpecification, FilterSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { TILE_DEPTH } from '../layers';

/**
 * The map's own look, drawn from open data (OpenMapTiles schema, served by OpenFreeMap): black land, darker water,
 * silver roads, buildings standing up from the ground. Three looks share one style, so switching costs a repaint and
 * not a reload: `dark` (drawn), `day` (Sentinel-2 from orbit), `night` (the lights, NASA).
 */
export const LOOKS = ['dark', 'day', 'night'] as const;
export type Look = (typeof LOOKS)[number];

export const LAND = '#12161c';
const WATER = '#04060a';
const SHORE = '#3d4a58';

type Expr = ExpressionSpecification;
const zoomed = (...stops: (number | string)[]): Expr => ['interpolate', ['linear'], ['zoom'], ...stops] as Expr;
const wide = (...stops: (number | string)[]): Expr => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops] as Expr;
const isClass = (...names: string[]): FilterSpecification => ['match', ['get', 'class'], names, true, false];

const REGULAR = ['Noto Sans Regular'];
const BOLD = ['Noto Sans Bold'];
const ITALIC = ['Noto Sans Italic'];

/** the layers of each look, by the start of their id: `d-` drawn ground, `s-` day, `n-` night; the rest is on every look */
export const lookOf = (layerId: string): Look | null => (layerId.startsWith('d-') ? 'dark' : layerId.startsWith('s-') ? 'day' : layerId.startsWith('n-') ? 'night' : null);

function road(id: string, classes: string[], minzoom: number, color: Expr | string, width: Expr, opacity: Expr | number = 1): LayerSpecification {
  return {
    id: `road-${id}`,
    type: 'line',
    source: 'street',
    'source-layer': 'transportation',
    minzoom,
    filter: ['all', ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false], isClass(...classes)] as FilterSpecification,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity },
  };
}

function place(id: string, classes: string[], minzoom: number, maxzoom: number, size: Expr, color: string, name: Expr, more: { caps?: boolean; font?: string[]; rank?: number } = {}): LayerSpecification {
  const filter: unknown[] = ['all', isClass(...classes)];
  // far out only the great ones: a rank grows as the place gets smaller
  if (more.rank) filter.push(['<=', ['coalesce', ['get', 'rank'], 99], ['step', ['zoom'], more.rank, minzoom + 1.5, more.rank * 2, minzoom + 3, 99]]);
  return {
    id: `place-${id}`,
    type: 'symbol',
    source: 'street',
    'source-layer': 'place',
    minzoom,
    maxzoom,
    filter: filter as FilterSpecification,
    layout: {
      'text-field': name,
      'text-font': more.font ?? REGULAR,
      'text-size': size,
      'text-max-width': 8,
      'text-padding': 6,
      'symbol-sort-key': ['coalesce', ['get', 'rank'], 99],
      ...(more.caps ? { 'text-transform': 'uppercase' as const, 'text-letter-spacing': 0.18 } : {}),
    },
    paint: { 'text-color': color, 'text-halo-color': 'rgba(3,4,6,0.9)', 'text-halo-width': 1.4 },
  };
}

export function mapStyle(language: string): StyleSpecification {
  const name: Expr = ['coalesce', ['get', `name:${language}`], ['get', 'name:latin'], ['get', 'name']];
  const tiles = (kind: string) => [`osint://tile/${kind}/{z}/{x}/{y}`];
  return {
    version: 8,
    projection: { type: 'globe' },
    glyphs: 'osint://glyphs/{fontstack}/{range}',
    sky: { 'sky-color': '#05070b', 'horizon-color': '#33414f', 'fog-color': '#0a0d12', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85, 'atmosphere-blend': zoomed(0, 0.55, 5, 0.35, 8, 0) },
    light: { anchor: 'viewport', color: '#e6edf5', intensity: 0.5, position: [1.25, 220, 42] },
    sources: {
      street: { type: 'vector', tiles: tiles('street'), maxzoom: TILE_DEPTH.street, attribution: '' },
      day: { type: 'raster', tiles: tiles('day'), tileSize: 256, maxzoom: TILE_DEPTH.day },
      night: { type: 'raster', tiles: tiles('night'), tileSize: 256, maxzoom: TILE_DEPTH.night },
      relief: { type: 'raster-dem', tiles: tiles('relief'), tileSize: 256, maxzoom: TILE_DEPTH.relief, encoding: 'terrarium' },
      radar: { type: 'raster', tiles: tiles('radar'), tileSize: 256, maxzoom: TILE_DEPTH.radar },
    },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': LAND } },
      { id: 's-photo', type: 'raster', source: 'day', layout: { visibility: 'none' }, paint: { 'raster-saturation': -0.35, 'raster-brightness-max': 0.82, 'raster-contrast': 0.08, 'raster-fade-duration': 150 } },
      { id: 'n-photo', type: 'raster', source: 'night', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } },

      { id: 'd-wood', type: 'fill', source: 'street', 'source-layer': 'landcover', filter: isClass('wood', 'grass', 'farmland'), paint: { 'fill-color': '#12181a', 'fill-opacity': zoomed(5, 0, 8, 0.9), 'fill-antialias': false } },
      { id: 'd-ice', type: 'fill', source: 'street', 'source-layer': 'landcover', filter: isClass('ice'), paint: { 'fill-color': '#1d242c', 'fill-antialias': false } },
      { id: 'd-town', type: 'fill', source: 'street', 'source-layer': 'landuse', filter: isClass('residential', 'suburb', 'neighbourhood', 'commercial', 'industrial', 'retail'), paint: { 'fill-color': '#181d25', 'fill-opacity': zoomed(6, 0, 9, 0.8, 14, 0.4) } },
      { id: 'd-relief', type: 'hillshade', source: 'relief', minzoom: 2, paint: { 'hillshade-exaggeration': zoomed(2, 0.55, 8, 0.55, 13, 0.25), 'hillshade-shadow-color': '#010203', 'hillshade-highlight-color': '#4a5665', 'hillshade-accent-color': '#07090c' } },
      { id: 'd-water', type: 'fill', source: 'street', 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': WATER } },
      { id: 'd-shore', type: 'line', source: 'street', 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'line-color': SHORE, 'line-width': zoomed(0, 0.4, 8, 0.8, 14, 1), 'line-opacity': zoomed(0, 0.75, 14, 0.5) } },
      { id: 'd-river', type: 'line', source: 'street', 'source-layer': 'waterway', minzoom: 7, paint: { 'line-color': '#131c25', 'line-width': wide(7, 0.4, 14, 3) } },
      { id: 'd-runway', type: 'line', source: 'street', 'source-layer': 'aeroway', minzoom: 10, filter: isClass('runway', 'taxiway'), paint: { 'line-color': '#232a33', 'line-width': wide(10, 0.6, 15, ['match', ['get', 'class'], 'runway', 22, 6] as unknown as number) } },

      road('path', ['path', 'track'], 14, '#1a2027', wide(14, 0.4, 18, 2)),
      road('minor', ['minor', 'service'], 12, '#1b2129', wide(12, 0.3, 14, 1.4, 18, 11)),
      road('rail', ['rail', 'transit'], 11, '#232a33', wide(11, 0.4, 18, 3), 0.8),
      road('mid', ['tertiary', 'secondary'], 9, '#262e38', wide(9, 0.4, 14, 2.4, 18, 17)),
      road('main', ['primary', 'trunk'], 6, zoomed(6, '#222a33', 12, '#36414d'), wide(6, 0.4, 12, 1.8, 18, 22)),
      road('motorway', ['motorway'], 4, zoomed(4, '#28323c', 12, '#4a5866'), wide(4, 0.4, 8, 1.1, 12, 2.4, 18, 24)),

      { id: 'border-state', type: 'line', source: 'street', 'source-layer': 'boundary', minzoom: 3.5, filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#3a4552', 'line-width': zoomed(4, 0.4, 10, 1), 'line-dasharray': [3, 3], 'line-opacity': 0.7 } },
      { id: 'border-country', type: 'line', source: 'street', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': '#6b7886', 'line-width': zoomed(1, 0.4, 6, 1, 12, 1.8), 'line-opacity': zoomed(1, 0.55, 5, 0.8) } },

      { id: 'radar', type: 'raster', source: 'radar', layout: { visibility: 'none' }, paint: { 'raster-opacity': zoomed(6, 0.55, 9, 0.3, 12, 0.06), 'raster-saturation': -0.2 } },

      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'street',
        'source-layer': 'building',
        minzoom: 13,
        filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 5], 0, '#0f1318', 12, '#161b22', 40, '#242d38', 110, '#43515f', 260, '#8396aa'],
          'fill-extrusion-height': zoomed(13, 0, 14.2, ['coalesce', ['get', 'render_height'], 5] as unknown as number),
          'fill-extrusion-base': zoomed(13, 0, 14.2, ['coalesce', ['get', 'render_min_height'], 0] as unknown as number),
          'fill-extrusion-opacity': zoomed(13, 0, 14, 0.9),
          'fill-extrusion-vertical-gradient': true,
        },
      },

      { id: 'name-water', type: 'symbol', source: 'street', 'source-layer': 'water_name', filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false], layout: { 'text-field': name, 'text-font': ITALIC, 'text-size': zoomed(0, 10, 6, 13), 'text-letter-spacing': 0.12, 'text-max-width': 7 }, paint: { 'text-color': '#4c5c6d', 'text-halo-color': 'rgba(2,3,5,0.8)', 'text-halo-width': 1 } },
      { id: 'name-road', type: 'symbol', source: 'street', 'source-layer': 'transportation_name', minzoom: 13, layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': REGULAR, 'text-size': zoomed(13, 9.5, 18, 13), 'text-letter-spacing': 0.04 }, paint: { 'text-color': '#7f8b98', 'text-halo-color': 'rgba(3,4,6,0.9)', 'text-halo-width': 1.4 } },
      place('quarter', ['suburb', 'neighbourhood', 'quarter'], 11.5, 16, zoomed(11, 9.5, 15, 12), '#74808c', name, { caps: true }),
      place('village', ['village', 'hamlet'], 10, 16, zoomed(10, 10, 15, 13), '#7d8894', name),
      place('town', ['town'], 7.5, 15, zoomed(7, 10, 14, 15), '#97a2ae', name, { rank: 12 }),
      place('state', ['state', 'province'], 4, 7.5, zoomed(4, 9, 7, 12), '#5f6b78', name, { caps: true, rank: 4 }),
      place('city', ['city'], 3.2, 14, zoomed(3, 10, 8, 15, 13, 20), '#c3ccd6', name, { rank: 3 }),
      place('country', ['country'], 0.6, 7, zoomed(1, 9.5, 5, 15), '#e3e9ef', name, { caps: true, font: BOLD, rank: 2 }),
      { id: 'house', type: 'symbol', source: 'street', 'source-layer': 'housenumber', minzoom: 17, layout: { 'text-field': ['get', 'housenumber'], 'text-font': REGULAR, 'text-size': 10 }, paint: { 'text-color': '#697582', 'text-halo-color': 'rgba(3,4,6,0.9)', 'text-halo-width': 1 } },
    ],
  };
}
