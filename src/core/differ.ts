import { walkFrom } from './replay';
import type { ChangeVerdict, DiffOptions, GraphSpec, NodeSpec, ThreadRecording } from './types';

interface FullEdge {
  from: string;
  to: string;
}

const edgeKey = (edge: FullEdge): string => `${edge.from}->${edge.to}`;

function nodeOf(spec: GraphSpec, name: string): NodeSpec {
  const node = spec.nodes[name];
  if (node === undefined) throw new Error(`unknown node ${name}`);
  return node;
}

function sameNode(a: NodeSpec, b: NodeSpec): boolean {
  if (a.description !== b.description) return false;
  if (a.sideEffects.length !== b.sideEffects.length) return false;
  for (let i = 0; i < a.sideEffects.length; i++) {
    if (a.sideEffects[i]?.idempotencyKey !== b.sideEffects[i]?.idempotencyKey) return false;
  }
  return (a.interrupts ?? false) === (b.interrupts ?? false);
}

export function reaches(spec: GraphSpec, fromNode: string, target: string): boolean {
  const visited = new Set<string>();
  walkFrom(spec, fromNode, (node) => visited.add(node));
  return visited.has(target);
}

// Nodes whose side effects fire on a fresh run before any interrupt gate stops
// the walk. The gate nodes themselves are excluded: their effects run after a
// resume, not before the pause.
function earlyEffectNodes(spec: GraphSpec): Set<string> {
  const early = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [spec.startNode];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    const node = spec.nodes[current];
    if (node === undefined) continue;
    if (node.interrupts) continue;
    if (node.sideEffects.length > 0) early.add(current);
    for (const edge of spec.edges) {
      if (edge.from === current && !seen.has(edge.to)) queue.push(edge.to);
    }
  }
  return early;
}

function fullEdges(spec: GraphSpec): FullEdge[] {
  const edges: FullEdge[] = [{ from: 'START', to: spec.startNode }];
  for (const edge of spec.edges) edges.push({ from: edge.from, to: edge.to });
  edges.push({ from: spec.endNode, to: 'END' });
  return edges;
}

function survives(endpoint: string, survivors: Set<string>): boolean {
  return endpoint === 'START' || endpoint === 'END' || survivors.has(endpoint);
}

// Classifies a spec change into verdicts. Renames are detected structurally,
// deletions are only safe when unreachable from every recorded resume point,
// and edge rewrites between surviving nodes are breaking except for the splice
// pattern that a plain insertion or deletion implies. diff(a, a) is always [].
export function diff(
  oldSpec: GraphSpec,
  newSpec: GraphSpec,
  options: DiffOptions,
): ChangeVerdict[] {
  const recordings: ThreadRecording[] = options.recordings ?? [];
  const verdicts: ChangeVerdict[] = [];
  const oldNames = Object.keys(oldSpec.nodes).sort();
  const newNames = Object.keys(newSpec.nodes).sort();
  const survivors = new Set(oldNames.filter((name) => name in newSpec.nodes));
  const removedNames = oldNames.filter((name) => !(name in newSpec.nodes));
  const addedNames = newNames.filter((name) => !(name in oldSpec.nodes));

  // rename detection: an old orphan pairs with a structurally identical new orphan
  const consumedNew = new Set<string>();
  const renamedOld = new Set<string>();
  for (const oldName of removedNames) {
    const match = addedNames.find(
      (name) => !consumedNew.has(name) && sameNode(nodeOf(oldSpec, oldName), nodeOf(newSpec, name)),
    );
    if (match !== undefined) {
      consumedNew.add(match);
      renamedOld.add(oldName);
      verdicts.push({
        kind: 'rename-node',
        ruleId: 'RG-RENAME',
        breaking: true,
        forcesReplay: true,
        evidence: `node '${oldName}' renamed to '${match}'; paused threads checkpointing '${oldName}' can no longer resume`,
      });
    }
  }

  // deletions: breaking only when a recorded thread would resume through the node
  for (const node of removedNames.filter((name) => !renamedOld.has(name))) {
    const threadIds = recordings
      .filter((recording) => reaches(oldSpec, recording.checkpoint.next, node))
      .map((recording) => recording.threadId);
    if (threadIds.length > 0) {
      verdicts.push({
        kind: 'delete-node',
        ruleId: 'RG-DELETE',
        breaking: true,
        forcesReplay: true,
        evidence: `thread(s) ${threadIds.map((id) => `'${id}'`).join(', ')} would resume through '${node}'`,
      });
    } else {
      verdicts.push({
        kind: 'delete-node',
        ruleId: 'RG-DELETE',
        breaking: false,
        forcesReplay: false,
        evidence: `node '${node}' deleted; unreachable from every recorded resume point`,
      });
    }
  }

  // additions: early side effects are flagged conservatively, the rest is additive
  const early = earlyEffectNodes(newSpec);
  for (const node of addedNames.filter((name) => !consumedNew.has(name))) {
    if (early.has(node)) {
      verdicts.push({
        kind: 'add-early-side-effect',
        ruleId: 'RG-EARLY-EFFECT',
        breaking: true,
        forcesReplay: true,
        evidence: `node '${node}' fires side effects before the interrupt gate on a fresh run`,
      });
    } else {
      verdicts.push({
        kind: 'add-node',
        ruleId: 'RG-ADDITIVE',
        breaking: false,
        forcesReplay: false,
        evidence: `node '${node}' added; no side effects before the interrupt gate`,
      });
    }
  }

  // interrupt moves between surviving or newly added nodes; a node consumed by
  // rename detection is reported once as a rename, never as a moved interrupt
  const lostInterrupts = oldNames.filter(
    (name) =>
      survivors.has(name) &&
      (nodeOf(oldSpec, name).interrupts ?? false) &&
      !(nodeOf(newSpec, name).interrupts ?? false),
  );
  const gainedInterrupts = newNames.filter(
    (name) =>
      !consumedNew.has(name) &&
      (nodeOf(newSpec, name).interrupts ?? false) &&
      !(oldSpec.nodes[name]?.interrupts ?? false),
  );
  for (const loser of lostInterrupts) {
    const gainer = gainedInterrupts[0];
    verdicts.push({
      kind: 'move-interrupt',
      ruleId: 'RG-INTERRUPT-MOVE',
      breaking: true,
      forcesReplay: true,
      evidence:
        gainer !== undefined
          ? `interrupt moved from '${loser}' to '${gainer}'`
          : `interrupt removed from '${loser}': recorded gates would no longer pause`,
    });
  }
  if (lostInterrupts.length === 0) {
    for (const gainer of gainedInterrupts) {
      verdicts.push({
        kind: 'move-interrupt',
        ruleId: 'RG-INTERRUPT-MOVE',
        breaking: false,
        forcesReplay: false,
        evidence: `interrupt added at '${gainer}'`,
      });
    }
  }

  // edge rewrites between surviving endpoints; splices from node churn are exempt
  const oldFull = fullEdges(oldSpec);
  const newFull = fullEdges(newSpec);
  const oldKeys = new Set(oldFull.map(edgeKey));
  const newKeys = new Set(newFull.map(edgeKey));
  const oldOnly = oldFull.filter((edge) => !newKeys.has(edgeKey(edge)));
  const newOnly = newFull.filter((edge) => !oldKeys.has(edgeKey(edge)));
  const kept = (edge: FullEdge) => survives(edge.from, survivors) && survives(edge.to, survivors);
  const exemptRemovals = new Set<string>();
  for (const node of addedNames) {
    const ins = newOnly.filter((edge) => edge.to === node);
    const outs = newOnly.filter((edge) => edge.from === node);
    for (const i of ins) {
      for (const o of outs) exemptRemovals.add(edgeKey({ from: i.from, to: o.to }));
    }
  }
  const exemptAdditions = new Set<string>();
  for (const node of removedNames) {
    const ins = oldOnly.filter((edge) => edge.to === node);
    const outs = oldOnly.filter((edge) => edge.from === node);
    for (const i of ins) {
      for (const o of outs) exemptAdditions.add(edgeKey({ from: i.from, to: o.to }));
    }
  }
  const rewiredRemoved = oldOnly
    .filter((edge) => kept(edge) && !exemptRemovals.has(edgeKey(edge)))
    .map(edgeKey)
    .sort();
  const rewiredAdded = newOnly
    .filter((edge) => kept(edge) && !exemptAdditions.has(edgeKey(edge)))
    .map(edgeKey)
    .sort();
  if (rewiredRemoved.length > 0 || rewiredAdded.length > 0) {
    verdicts.push({
      kind: 'rewrite-edge',
      ruleId: 'RG-EDGE',
      breaking: true,
      forcesReplay: true,
      evidence: `edges rewired: removed ${rewiredRemoved.length > 0 ? rewiredRemoved.join(', ') : 'none'}; added ${
        rewiredAdded.length > 0 ? rewiredAdded.join(', ') : 'none'
      }`,
    });
  }

  // state field changes
  const oldFields = new Map(oldSpec.stateFields.map((field) => [field.name, field]));
  const newFields = new Map(newSpec.stateFields.map((field) => [field.name, field]));
  for (const field of oldSpec.stateFields) {
    const next = newFields.get(field.name);
    if (next === undefined) {
      verdicts.push({
        kind: 'remove-state-field',
        ruleId: 'RG-STATE-TIGHTEN',
        breaking: true,
        forcesReplay: true,
        evidence: `state field '${field.name}' removed`,
      });
      continue;
    }
    if (next.type !== field.type) {
      verdicts.push({
        kind: 'narrow-state-type',
        ruleId: 'RG-STATE-TIGHTEN',
        breaking: true,
        forcesReplay: true,
        evidence: `state field '${field.name}' narrowed from ${field.type} to ${next.type}`,
      });
    }
    if ((field.reducer ?? 'lastValue') !== (next.reducer ?? 'lastValue')) {
      verdicts.push({
        kind: 'change-reducer',
        ruleId: 'RG-REDUCER',
        breaking: true,
        forcesReplay: true,
        evidence: `reducer for state field '${field.name}' changed from ${field.reducer ?? 'lastValue'} to ${
          next.reducer ?? 'lastValue'
        }`,
      });
    }
  }
  for (const field of newSpec.stateFields) {
    if (!oldFields.has(field.name)) {
      verdicts.push({
        kind: 'add-optional-field',
        ruleId: 'RG-ADDITIVE',
        breaking: false,
        forcesReplay: false,
        evidence: `state field '${field.name}' added (optional)`,
      });
    }
  }
  return verdicts;
}
