/**
 * The Cardinal's tree, as the office counts it and «Среда» draws it. A node is always a record: a direction the scout
 * looks into, a knowledge card, a quest, a rule, a mechanic. Its state is read from what the records show, never set.
 */
export const TREE_STATES = ['dark', 'seen', 'bud', 'growing', 'taken', 'fruit', 'hollow'] as const;
/**
 * dark: nobody looked there · seen: looked, nothing useful yet · bud: found and checked, waits for an answer · growing:
 * being built or on trial · taken: in the system, its use not shown · fruit: the records show it works · hollow: in the
 * system, and the records show it does not work
 */
export type TreeState = (typeof TREE_STATES)[number];
export type TreeKind = 'branch' | 'card' | 'quest' | 'rule' | 'mechanic';

export interface TreeNode {
  id: string;
  area: string;
  /** the node it grows from; null = from the part itself */
  parent: string | null;
  kind: TreeKind;
  state: TreeState;
  /** '' for a mechanic: its name is the interface's (ru.settings.mechanics) */
  title: string;
  /** what it gives, or why it is there */
  detail: string;
  /** the record behind the state */
  proof: string;
  /** when it came to this state, as far as the records say */
  at: string | null;
  url: string;
  /** a branch: grown by the system (not from the code), dried up, how many times the scout was there */
  grown?: boolean;
  dry?: boolean;
  visits?: number;
}

export interface TreeCounts {
  taken: number;
  fruit: number;
  growing: number;
  buds: number;
  hollow: number;
  /** looked at and not needed, dismissed, or already there: not drawn */
  withered: number;
}

export interface KnowledgeTree {
  nodes: TreeNode[];
  counts: TreeCounts;
  /** by day, oldest first */
  days: { day: string; taken: number; fruit: number }[];
}
