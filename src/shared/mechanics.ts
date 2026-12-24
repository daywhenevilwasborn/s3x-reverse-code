import type { Mechanics } from './settings';

/**
 * The system's own mechanics: what each one is called, and the prefix every change it makes carries in the decision
 * journal, so «откатить всё» finds exactly its changes. The switches are settings.reverse.mechanics.
 *
 * The rules each mechanic keeps (AGENTS.md, «Mechanics»): it can be switched off; every change it makes to the
 * records goes through `actions.systemChange` with its inverse; nothing it keeps grows without a cap; where it has a
 * measure, getting worse sends it back to trial by itself.
 */
export type MechanicId = keyof Mechanics;

export interface MechanicInfo {
  id: MechanicId;
  /** the module whose code runs it */
  module: string;
  /** every journal kind of this mechanic starts with it: `mech.<word>.` */
  prefix: string;
}

export const MECHANICS: readonly MechanicInfo[] = [
  { id: 'painLadder', module: 'agents', prefix: 'mech.pain.' },
  { id: 'repairer', module: 'agents', prefix: 'mech.repair.' },
  { id: 'launchRead', module: 'pulse', prefix: 'mech.launch.' },
  { id: 'newFirms', module: 'finder', prefix: 'mech.firms.' },
  { id: 'skillBook', module: 'habitat', prefix: 'mech.skill.' },
  { id: 'thirdKey', module: 'habitat', prefix: 'mech.third.' },
  { id: 'attention', module: 'core', prefix: 'mech.attention.' },
  { id: 'intent', module: 'agents', prefix: 'mech.intent.' },
  { id: 'driftGuard', module: 'pulse', prefix: 'mech.drift.' },
  { id: 'stressSteps', module: 'pulse', prefix: 'mech.stress.' },
  { id: 'shield', module: 'agents', prefix: 'mech.shield.' },
  { id: 'lookalike', module: 'finder', prefix: 'mech.lookalike.' },
  { id: 'nightPrep', module: 'agents', prefix: 'mech.night.' },
  { id: 'eliteMap', module: 'pulse', prefix: 'mech.elite.' },
  { id: 'questGoals', module: 'agents', prefix: 'mech.quest.' },
  { id: 'questAutostart', module: 'agents', prefix: 'mech.questgo.' },
  { id: 'sleepMemory', module: 'agents', prefix: 'mech.sleep.' },
  { id: 'idleDuties', module: 'agents', prefix: 'mech.idle.' },
  { id: 'holidays', module: 'agents', prefix: 'mech.holiday.' },
  { id: 'pictureAsk', module: 'agents', prefix: 'mech.picask.' },
  { id: 'risingBar', module: 'agents', prefix: 'mech.bar.' },
  { id: 'treeGrowth', module: 'agents', prefix: 'mech.tree.' },
  { id: 'vaultCopy', module: 'agents', prefix: 'mech.vault.' },
];

export const MECHANIC_IDS = MECHANICS.map((m) => m.id) as [MechanicId, ...MechanicId[]];

/** The mechanic a journal kind belongs to; null for the Eye's own actions. */
export const mechanicOfKind = (kind: string): MechanicInfo | null => MECHANICS.find((m) => kind.startsWith(m.prefix)) ?? null;

/** What the Settings list shows for one mechanic: its changes still in force, undone ones, the last one. */
export interface MechanicChanges {
  id: MechanicId;
  alive: number;
  undone: number;
  lastAt: string | null;
}
