import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { Cameras } from './cameras';
import { osintContract } from './contract';
import { seedOsintDemo } from './demo';
import { DossierService } from './dossier/service';
import { Places } from './places';
import { LayerService } from './service';
import { MapTiles } from './tiles';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

const places = perContext((ctx: AppContext) => new Places(ctx));
const tiles = perContext((ctx: AppContext) => new MapTiles(ctx));
export const dossierService = perContext((ctx: AppContext) => new DossierService(ctx, places(ctx)));
export const layerService = perContext((ctx: AppContext) => new LayerService(ctx, () => dossierService(ctx).list()));

const cameras = perContext((ctx: AppContext) => new Cameras(ctx, () => layerService(ctx).layer('roadcams'), () => layerService(ctx).webcams()));

export default defineModule({
  id: 'osint',
  migrations,

  ipc: (ctx) => {
    const layers = layerService(ctx);
    const dossiers = dossierService(ctx);
    const changed = () => ctx.events.emit({ type: 'data:changed', namespace: 'osint' });
    return [
      implement(osintContract, {
        states: () => layers.states(),
        layer: ({ id, box, zoom }) => layers.layer(id, box, zoom),
        item: ({ id, ref, of }) => layers.item(id, ref, of),
        now: () => layers.now(),
        tile: ({ kind, z, x, y }) => tiles(ctx).tile(kind, z, x, y),
        glyphs: ({ font, range }) => tiles(ctx).glyphs(font, range),
        picture: ({ url }) => cameras(ctx).picture(url),
        live: ({ url, after }) => cameras(ctx).live(url, after),
        cameras: (ask) => cameras(ctx).page(ask),
        places: ({ q }) => places(ctx).find(q),
        cases: () => dossiers.list(),
        openCase: ({ id }) => dossiers.get(id),
        investigate: async ({ query }) => {
          const found = await dossiers.investigate(query);
          changed();
          return found;
        },
        recheck: async ({ id }) => {
          const found = await dossiers.recheck(id);
          changed();
          return found;
        },
        note: ({ id, note }) => {
          dossiers.note(id, note);
          changed();
        },
        remove: ({ id }) => {
          dossiers.remove(id);
          changed();
        },
      }),
    ];
  },

  seedDemo: (ctx) => seedOsintDemo(ctx),
});
