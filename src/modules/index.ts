/**
 * MODULE REGISTRY — the single place that decides which modules are active.
 *
 * One line per module. Order = side-nav order = migration order.
 * A module is the folder `src/modules/<id>/` containing:
 *   main.ts       main-process half (migrations, service, IPC handlers, tools, reminders, demo data)
 *   ui.tsx        renderer half (screen, nav entry, command-palette commands)
 *   contract.ts   typed IPC contract shared by both halves
 *   migrations/   plain SQL files 001_*.sql …
 *   *.test.ts     tests
 * Adding or removing a module touches only this list.
 */
export const MODULES = [
  'dashboard',
  'today',
  'altar',
  'market',
  'pulse',
  'leads',
  'finder',
  'frontoffice',
  'templates',
  'projects',
  'money',
  'tasks',
  'content',
  'notes',
  'signals',
  'gigs',
  'bids',
  'site',
  'portfolio',
  'works',
  'quality',
  'journal',
  'agents',
  'habitat',
  'telegram',
  'system',
  'settings',
] as const;

export type ModuleId = (typeof MODULES)[number];
