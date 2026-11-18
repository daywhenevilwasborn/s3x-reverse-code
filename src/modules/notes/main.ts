import { z } from 'zod';
import { truncate } from '@shared/text';
import { ru } from '@renderer/i18n/ru';
import { defineAction } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { perContext } from '@main/core/per-context';
import { migrationsFromFiles } from '@main/db/migrate';
import { readOnlyView } from '@main/db/readonly';
import { implement } from '@main/ipc/router';
import { defineModule } from '@main/module-types';
import { userAskedForPrivate } from '@main/system/privacy';
import { defineTool } from '@main/system/tool-types';
import { notesContract } from './contract';
import { seedNotesDemo } from './demo';
import { NotesService, searchNotes, stripMarks } from './service';
import { VaultService } from './vault';
import { buildGalaxy, memoryDir, readMemory, readMemoryNote } from './galaxy';

const migrations = migrationsFromFiles(import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true }));

export const notesService = perContext((ctx: AppContext) => new NotesService(ctx));
export const vaultService = perContext((ctx: AppContext) => new VaultService(ctx));

export default defineModule({
  id: 'notes',
  migrations,

  ipc: (ctx) => {
    const svc = notesService(ctx);
    const reader = readOnlyView(ctx.db);
    const vault = vaultService(ctx);
    return [
      implement(notesContract, {
        // the UI belongs to the owner: private notes are listed (marked) there
        list: ({ q, tag, limit }) => searchNotes(reader, { q, tag, limit, includePrivate: true }),
        get: ({ id }) => svc.get(id),
        create: (input) => svc.create(input),
        update: ({ id, patch }) => svc.update(id, patch),
        remove: ({ id }) => svc.remove(id),
        tags: () => svc.tags(),
        vaultStatus: () => vault.status(),
        vaultScan: () => vault.scan(),
        vaultRead: ({ path }) => vault.read(path),
        vaultWrite: ({ path, content, baseMtimeMs }) => vault.write(path, content, baseMtimeMs),
        vaultChoose: async () => {
          const folder = await ctx.platform.pickFolder({ title: ru.notesMain.vaultTitle });
          if (!folder) return null;
          ctx.settings.update('reverse', { vaultPath: folder });
          return vault.status();
        },
        vaultFolders: () => vault.folders(),
        vaultCreate: ({ name, content }) => vault.create(name, content),
        vaultByEntity: ({ type, id }) => vault.byEntity(type, id),
        galaxy: () => {
          const dir = memoryDir();
          return { ...buildGalaxy(readMemory(dir), vault.scan().notes), memoryPath: dir };
        },
        galaxyRead: ({ source, path }) => (source === 'memory' ? readMemoryNote(memoryDir(), path) : vault.read(path)),
      }),
    ];
  },

  actionKinds: (ctx) => {
    const svc = notesService(ctx);
    return [
      defineAction({
        kind: 'note.create',
        module: 'notes',
        outbound: false,
        assistant: true,
        schema: z.object({
          title: z.string().trim().min(1).max(200),
          body: z.string().max(20_000).default(''),
          tags: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
          private: z.boolean().default(false),
        }),
        describe: (p) => ru.actionKinds.noteCreate(p.title, p.body),
        execute: (p) => ru.notesMain.created(svc.create(p).id),
        autonomy: {
          level: 1,
          run: (p) => {
            const note = svc.create(p);
            return { message: ru.notesMain.created(note.id), undo: { noteId: note.id } };
          },
          undo: (data) => {
            const { noteId } = data as { noteId: number };
            svc.remove(noteId);
            return ru.notesMain.removed(noteId);
          },
        },
      }),
    ];
  },

  tools: () => [
    defineTool({
      name: 'search_notes',
      recordType: 'note',
      description:
        'Full-text search in the knowledge base (markdown notes). Words are prefix-matched; "#tag" filters by tag. Private notes are excluded unless the user explicitly asked about private/personal notes.',
      args: z.object({
        query: z.string().max(200).default(''),
        tag: z.string().max(40).optional(),
        include_private: z.boolean().default(false),
        limit: z.number().int().min(1).max(20).default(8),
      }),
      run: (args, t) => {
        const allowPrivate = args.include_private && userAskedForPrivate(t.userText);
        const visible = searchNotes(t.db, { q: args.query, tag: args.tag, limit: args.limit, includePrivate: allowPrivate });
        const all = allowPrivate ? visible : searchNotes(t.db, { q: args.query, tag: args.tag, limit: 1, includePrivate: true });
        return {
          total: visible.total,
          private_hidden: Math.max(0, all.total - visible.total),
          notes: visible.items.map((n) => ({ id: n.id, title: n.title, tags: n.tags, private: n.private, excerpt: truncate(stripMarks(n.snippet), 240) })),
        };
      },
    }),
    defineTool({
      name: 'get_note',
      recordType: 'note',
      description: 'Full text of one note by id (truncated to the tool budget). Private notes are withheld unless the user explicitly asked for private notes.',
      args: z.object({ id: z.number().int().positive() }),
      run: (args, t) => {
        const note = t.db.get<{ id: number; title: string; body: string; tags: string; private: number; updated_at: string }>(
          'SELECT id, title, body, tags, private, updated_at FROM notes WHERE id = ?',
          [args.id],
        );
        if (!note) return { found: false, id: args.id };
        if (note.private === 1 && !userAskedForPrivate(t.userText)) return { found: true, id: note.id, private: true, withheld: true };
        return { found: true, id: note.id, title: note.title, tags: note.tags.trim().split(/\s+/).filter(Boolean), updated_at: note.updated_at, body: note.body };
      },
    }),
  ],

  search: (ctx, query, limit) =>
    searchNotes(readOnlyView(ctx.db), { q: query, limit, includePrivate: true }).items.map((n) => ({
      module: 'notes',
      kind: 'note',
      id: n.id,
      title: n.title,
      subtitle: truncate(stripMarks(n.snippet).replace(/\s+/g, ' '), 90),
      target: { screen: 'notes', id: n.id },
    })),

  seedDemo: (ctx) => seedNotesDemo(ctx, notesService(ctx)),

  start: (ctx) => {
    const vault = vaultService(ctx);
    vault.startWatching();
    ctx.events.on('settings:changed', ({ section }) => {
      if (section === 'reverse' && vault.watching() !== vault.root()) vault.startWatching();
    });
  },

  stop: () => {
    // watchers belong to the app runtime; nothing to flush
  },
});
