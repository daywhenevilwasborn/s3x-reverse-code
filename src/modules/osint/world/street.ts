import { core, noteCompute, outBytes, putBytes } from '@main/native/core';

/**
 * What the map's style reads of a street tile: the layers and their properties (a test compares this with the style).
 * Everything else is cut out by the Rust core before the tile goes to the window: nine tenths of a tile of the whole
 * world are names of cities in eighty languages.
 */
const NAMES = 'name,name:latin,name:ru,name:pl,name:en';
export const STREET_SPEC = [
  `place:class,rank,${NAMES}`,
  'water:brunnel',
  `water_name:${NAMES}`,
  'boundary:admin_level,maritime',
  'landcover:class',
  'landuse:class',
  'waterway:',
  'aeroway:class',
  'transportation:class',
  `transportation_name:${NAMES}`,
  'building:render_height,render_min_height,hide_3d',
  'housenumber:housenumber',
].join(';');
const spec = new TextEncoder().encode(STREET_SPEC);

/** The light tile; the tile as it came when the core is not there or cannot read it. */
export function lightStreet(tile: Uint8Array): Uint8Array {
  const x = core();
  noteCompute('osint', !!x?.tile_slim);
  if (!x?.tile_slim || !tile.length) return tile;
  const [p, n] = putBytes(x, tile, spec);
  const size = x.tile_slim(p, n, tile.length, spec.length);
  return size < 0 ? tile : outBytes(x, size);
}
