import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { Cameras } from './cameras';
import { osintContract } from './contract';
import { seedOsintDemo } from './demo';
import { DossierService } from './dossier/service';
import { FirmService } from './firm/service';
import { Places } from './places';
import { LayerService } from './service';
import { pageOf } from './sites';
import { MapTiles } from './tiles';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

const places = perContext((ctx: AppContext) => new Places(ctx));
const tiles = perContext((ctx: AppContext) => new MapTiles(ctx));
export const dossierService = perContext((ctx: AppContext) => new DossierService(ctx, places(ctx)));
const firms = perContext((ctx: AppContext) => new FirmService(ctx, dossierService(ctx)));
export const layerService = perContext((ctx: AppContext) => new LayerService(ctx, () => dossierService(ctx).list()));

/** Which card asked for its camera's page last: one closed meanwhile must not open a page behind the back of the next. */
const siteTurn = perContext(() => ({ n: 0 }));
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
        siteOpen: async ({ url }) => {
          const { cameraSite } = ctx.platform;
          const turn = siteTurn(ctx);
          const mine = (turn.n += 1);
          if (!cameraSite || !(await cameras(ctx).names(url)) || mine !== turn.n) return null;
          const page = pageOf(url);
          return cameraSite.open(page.url, page.referrer);
        },
        siteBounds: ({ rect }) => ctx.platform.cameraSite?.bounds(rect),
        siteNav: ({ action }) => {
          if (action === 'close') siteTurn(ctx).n += 1;
          ctx.platform.cameraSite?.nav(action);
        },
        siteLost: async ({ url }) => {
          if (await cameras(ctx).names(url)) await layers.links.look(url);
        },
        places: ({ q }) => places(ctx).find(q),
        cases: () => dossiers.list(),
        openCase: ({ id }) => dossiers.get(id),
        investigate: async ({ query }) => {
          const found = await dossiers.investigate(query);
          changed();
          return found;
        },
        person: async ({ query }) => {
          const found = await dossiers.person(query);
          changed();
          return found;
        },
        recheck: async ({ id }) => {
          const found = await dossiers.recheck(id);
          changed();
          return found;
        },
        firms: ({ gigIds }) => firms(ctx).marks(gigIds),
        askFirm: async (ask) => {
          const answer = await firms(ctx).ask(ask);
          if (answer.found) changed();
          return answer;
        },
        pickFirm: async ({ query, ...origin }) => {
          const found = await firms(ctx).pick(query, origin);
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
