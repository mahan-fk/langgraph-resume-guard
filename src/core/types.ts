// Shared type vocabulary for the resume guard: graph specs, thread recordings,
// change classifications and the Result pattern used by fallible operations.

export const TYPE_KINDS = ['string', 'number', 'boolean', 'array', 'object'] as const;
export type TypeKind = (typeof TYPE_KINDS)[number];

export const REDUCER_KINDS = ['lastValue', 'append'] as const;
export type ReducerKind = (typeof REDUCER_KINDS)[number];

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SideEffect {
  idempotencyKey: string;
}

export interface NodeSpec {
  description: string;
  sideEffects: SideEffect[];
  interrupts?: boolean;
}

export interface EdgeSpec {
  from: string;
  to: string;
}

export interface StateFieldSpec {
  name: string;
  type: TypeKind;
  reducer?: ReducerKind;
}

export interface GraphSpec {
  nodes: Record<string, NodeSpec>;
  edges: EdgeSpec[];
  stateFields: StateFieldSpec[];
  startNode: string;
  endNode: string;
}

export interface ExecutionLogEntry {
  node: string;
  firedEffects: string[];
}

export interface Checkpoint {
  next: string;
  values: Record<string, unknown>;
}

export interface ThreadRecording {
  threadId: string;
  checkpoint: Checkpoint;
  executionLog: ExecutionLogEntry[];
  recordedAt: string;
}

export const CHANGE_KINDS = [
  'rename-node',
  'delete-node',
  'add-node',
  'move-interrupt',
  'rewrite-edge',
  'remove-state-field',
  'add-optional-field',
  'narrow-state-type',
  'change-reducer',
  'add-early-side-effect',
] as const satisfies readonly string[];
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const RULE_IDS = [
  'RG-RENAME',
  'RG-DELETE',
  'RG-STATE-TIGHTEN',
  'RG-REDUCER',
  'RG-INTERRUPT-MOVE',
  'RG-EDGE',
  'RG-EARLY-EFFECT',
  'RG-ADDITIVE',
] as const satisfies readonly string[];
export type RuleId = (typeof RULE_IDS)[number];

export interface ChangeVerdict {
  kind: ChangeKind;
  ruleId: RuleId;
  breaking: boolean;
  forcesReplay: boolean;
  evidence: string;
}

export interface DiffOptions {
  recordings: ThreadRecording[];
}

export interface ReplayOutcome {
  threadId: string;
  blocked: boolean;
  resumed: boolean;
  completed: boolean;
  pauseNode: string | null;
  reexecutions: string[];
  firedPostResume: string[];
  divergences: string[];
}
