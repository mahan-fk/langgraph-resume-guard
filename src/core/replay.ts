import {
  Annotation,
  Command,
  END,
  interrupt,
  MemorySaver,
  START,
  StateGraph,
} from '@langchain/langgraph';
import type {
  ExecutionLogEntry,
  GraphSpec,
  ReplayOutcome,
  StateFieldSpec,
  ThreadRecording,
} from './types';

const MAX_INTERRUPT_ROUNDS = 8;

export function shapeOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

type GraphConfig = { configurable: { thread_id: string } };

type GraphSnapshot = { values: Record<string, unknown>; next: string[] };

type OpaqueGraph = {
  invoke: (input: unknown, config: GraphConfig) => Promise<unknown>;
  getState: (config: GraphConfig) => Promise<GraphSnapshot>;
};

interface BuilderShape {
  addNode(name: string, fn: () => Promise<Record<string, unknown>>): BuilderShape;
  addEdge(from: string, to: string): BuilderShape;
  compile(options: { checkpointer: MemorySaver }): OpaqueGraph;
}

function channelFor(field: StateFieldSpec) {
  if ((field.reducer ?? 'lastValue') === 'append') {
    return Annotation<unknown[]>({
      reducer: (left: unknown[], right: unknown) =>
        Array.isArray(right) ? [...(left ?? []), ...right] : [...(left ?? []), right],
      default: () => [],
    });
  }
  return Annotation<unknown>({
    reducer: (_left: unknown, right: unknown) => right,
    default: () => '',
  });
}

// Builds a real LangGraph StateGraph from a spec. Every node stamps each state
// field with its own name as the token; the reducer decides the aggregated
// shape. interrupt() pauses the run at gate nodes; a Command resumes it.
function buildGraph(spec: GraphSpec, journal: ExecutionLogEntry[]): OpaqueGraph {
  const channels: Record<string, ReturnType<typeof channelFor>> = {};
  for (const field of spec.stateFields) channels[field.name] = channelFor(field);
  // The channel set is data driven, so Annotation.Root is assembled at runtime
  // and the compiled graph handles are held behind the interfaces above.
  const state = Annotation.Root(channels) as unknown;
  const builder = new StateGraph(state as never) as unknown as BuilderShape;
  for (const [name, node] of Object.entries(spec.nodes)) {
    builder.addNode(name, async () => {
      if (node.interrupts) {
        interrupt({ node: name });
      }
      const firedEffects = node.sideEffects.map((effect) => effect.idempotencyKey);
      journal.push({ node: name, firedEffects });
      const update: Record<string, unknown> = {};
      for (const field of spec.stateFields) update[field.name] = name;
      return update;
    });
  }
  builder.addEdge(START, spec.startNode);
  for (const edge of spec.edges) builder.addEdge(edge.from, edge.to);
  builder.addEdge(spec.endNode, END);
  return builder.compile({ checkpointer: new MemorySaver() });
}

function cloneValues(values: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(values)) as Record<string, unknown>;
}

// Runs a spec under MemorySaver and records where the run paused.
export async function recordThread(
  spec: GraphSpec,
  opts?: { threadId?: string },
): Promise<ThreadRecording> {
  const threadId = opts?.threadId ?? `t-${crypto.randomUUID().slice(0, 8)}`;
  const journal: ExecutionLogEntry[] = [];
  const graph = buildGraph(spec, journal);
  const config: GraphConfig = { configurable: { thread_id: threadId } };
  await graph.invoke({}, config);
  const snapshot = await graph.getState(config);
  const next = snapshot.next[0] ?? '';
  return {
    threadId,
    checkpoint: { next, values: cloneValues(snapshot.values) },
    executionLog: journal.map((entry) => ({
      node: entry.node,
      firedEffects: [...entry.firedEffects],
    })),
    recordedAt: new Date().toISOString(),
  };
}

// Replays a recorded paused thread against a new spec. The new graph is run
// from START up to its pause point (the reconstruction phase), then resumed
// with a Command. Reexecutions are keys that fired post resume and had also
// fired before the pause in the recorded run.
export async function resumeThread(
  spec: GraphSpec,
  recording: ThreadRecording,
  expectedEffectKeys?: string[],
): Promise<ReplayOutcome> {
  const outcome: ReplayOutcome = {
    threadId: recording.threadId,
    blocked: false,
    resumed: false,
    completed: false,
    pauseNode: null,
    reexecutions: [],
    firedPostResume: [],
    divergences: [],
  };
  const values = recording.checkpoint?.values;
  if (values === null || typeof values !== 'object' || Array.isArray(values)) {
    outcome.blocked = true;
    outcome.divergences.push('checkpoint.values must be an object');
    return outcome;
  }
  const newFields = new Map(spec.stateFields.map((field) => [field.name, field]));
  for (const key of Object.keys(values).sort()) {
    if (!newFields.has(key)) {
      outcome.blocked = true;
      outcome.divergences.push(`state field ${key} missing from new spec`);
    }
  }
  for (const field of spec.stateFields) {
    if (!Object.hasOwn(values, field.name)) continue;
    const recordedShape = shapeOf(values[field.name]);
    if ((field.type === 'array') !== (recordedShape === 'array')) {
      outcome.blocked = true;
      outcome.divergences.push(
        `state field ${field.name} declares type ${field.type} but the recorded value has shape ${recordedShape}`,
      );
    }
  }
  if (outcome.blocked) return outcome;
  const recordedNext = recording.checkpoint?.next ?? '';
  if (recordedNext === '') {
    outcome.blocked = true;
    outcome.divergences.push('recording is not paused: checkpoint.next is empty');
    return outcome;
  }
  const journal: ExecutionLogEntry[] = [];
  const graph = buildGraph(spec, journal);
  const config: GraphConfig = { configurable: { thread_id: recording.threadId } };
  await graph.invoke({}, config);
  const preResume = await graph.getState(config);
  if (!(recordedNext in spec.nodes)) {
    outcome.divergences.push('stall: checkpoint.next names a node absent from the new spec');
    outcome.pauseNode = preResume.next[0] ?? null;
    return outcome;
  }
  const phaseBoundary = journal.length;
  let snapshot = preResume;
  let finalValues: Record<string, unknown> | null = null;
  if (snapshot.next.length === 0) {
    outcome.divergences.push(
      'replay ran to completion without pausing: no interrupt remains before END',
    );
    outcome.completed = true;
    finalValues = snapshot.values;
  } else {
    outcome.pauseNode = snapshot.next[0] ?? null;
    let rounds = 0;
    while (snapshot.next.length > 0 && rounds < MAX_INTERRUPT_ROUNDS) {
      await graph.invoke(new Command({ resume: { approved: true } }), config);
      snapshot = await graph.getState(config);
      rounds += 1;
    }
    outcome.resumed = true;
    if (snapshot.next.length > 0) {
      outcome.divergences.push(
        `resume did not settle after ${MAX_INTERRUPT_ROUNDS} interrupt rounds`,
      );
    } else {
      outcome.completed = true;
      finalValues = snapshot.values;
    }
  }
  const postResume = journal.slice(phaseBoundary);
  const firedKeys: string[] = [];
  for (const entry of postResume) {
    for (const key of entry.firedEffects) {
      if (!firedKeys.includes(key)) firedKeys.push(key);
    }
  }
  outcome.firedPostResume = firedKeys;
  const prePauseFired = new Set<string>();
  for (const entry of recording.executionLog) {
    for (const key of entry.firedEffects) prePauseFired.add(key);
  }
  outcome.reexecutions = firedKeys.filter((key) => prePauseFired.has(key));
  if (outcome.completed && finalValues !== null) {
    for (const field of spec.stateFields) {
      if (!Object.hasOwn(values, field.name)) continue;
      const recordedShape = shapeOf(values[field.name]);
      const finalShape = shapeOf(finalValues[field.name]);
      if (recordedShape !== finalShape) {
        outcome.divergences.push(
          `reducer changed for field ${field.name}: recorded ${recordedShape} but final ${finalShape}`,
        );
      }
    }
    if (expectedEffectKeys !== undefined) {
      const fired = new Set<string>();
      for (const entry of journal) {
        for (const key of entry.firedEffects) fired.add(key);
      }
      for (const key of expectedEffectKeys) {
        if (!fired.has(key)) outcome.divergences.push(`missing side effect: ${key}`);
      }
    }
  }
  return outcome;
}

// Depth first walk from a node over the edge set with alphabetical branch
// order and a cycle guard. The from node itself is visited.
export function walkFrom(spec: GraphSpec, fromNode: string, visit: (node: string) => void): void {
  if (!(fromNode in spec.nodes)) return;
  const adjacency = new Map<string, string[]>();
  for (const edge of spec.edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }
  for (const list of adjacency.values()) list.sort();
  const seen = new Set<string>();
  const stack: string[] = [fromNode];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    visit(current);
    const children = adjacency.get(current) ?? [];
    for (let i = children.length - 1; i >= 0; i--) {
      const next = children[i];
      if (next !== undefined && !seen.has(next)) stack.push(next);
    }
  }
}

// Collects the side effect idempotency keys on the route from a node to END.
export function effectsOnRoute(spec: GraphSpec, fromNode: string): string[] {
  const keys: string[] = [];
  walkFrom(spec, fromNode, (node) => {
    const nodeSpec = spec.nodes[node];
    if (nodeSpec === undefined) return;
    for (const effect of nodeSpec.sideEffects) {
      if (!keys.includes(effect.idempotencyKey)) keys.push(effect.idempotencyKey);
    }
  });
  return keys;
}
