// Micro benchmark for the guard pipeline. Runs each op 30 times after 3 warmups
// (both tunable through BENCH_RUNS / BENCH_WARMUPS) and reports nearest rank
// p50 and p95. Writes bench/results.json and bench/results.csv and prints the
// environment plus the measurement table.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadThread, saveThread, specFromJson } from '../src/adapters/spec-io';
import { diff } from '../src/core/differ';
import { effectsOnRoute, recordThread, resumeThread } from '../src/core/replay';
import type { ThreadRecording } from '../src/core/types';
import type { Scenario } from '../test/helpers/scenario';
import { loadAllScenarios } from '../test/helpers/scenario';

const RUNS = Number(process.env.BENCH_RUNS ?? 30);
const WARMUPS = Number(process.env.BENCH_WARMUPS ?? 3);

interface BenchOp {
  name: string;
  run: () => unknown;
}

function scenario(name: string): Scenario {
  const all = loadAllScenarios();
  if (!all.ok) throw new Error(all.error);
  const found = all.value.find((s) => s.name === name);
  if (found === undefined) throw new Error(`scenario ${name} not found`);
  return found;
}

const payment = scenario('approval-payment-rerun');
const rename = scenario('rename-node');
const addNode = scenario('add-node-safe');
const addField = scenario('add-optional-field');
const oldJsonText = readFileSync(join(addField.dir, 'old.json'), 'utf8');
const tempDir = mkdtempSync(join(tmpdir(), 'lrg-bench-'));
const threadPath = join(tempDir, 'roundtrip.jsonl');
const roundTripRecording: ThreadRecording = addField.recording;

const ops: BenchOp[] = [
  {
    name: 'guard static diff',
    run: () => {
      diff(payment.oldSpec, payment.newSpec, { recordings: [payment.recording] });
    },
  },
  {
    name: 'recordThread',
    run: () => {
      return recordThread(addField.oldSpec, { threadId: 't-bench-record' });
    },
  },
  {
    name: 'resumeThread stall',
    run: () => {
      return resumeThread(rename.newSpec, rename.recording);
    },
  },
  {
    name: 'resumeThread clean',
    run: () => {
      const keys = effectsOnRoute(addNode.oldSpec, addNode.recording.checkpoint.next);
      return resumeThread(addNode.newSpec, addNode.recording, keys);
    },
  },
  {
    name: 'spec-io roundtrip',
    run: () => {
      const spec = specFromJson(oldJsonText);
      if (!spec.ok) throw new Error(spec.error);
      rmSync(threadPath, { force: true });
      const saved = saveThread(threadPath, roundTripRecording);
      if (!saved.ok) throw new Error(saved.error);
      const loaded = loadThread(threadPath);
      if (!loaded.ok || loaded.value.length !== 1) throw new Error('roundtrip failed');
    },
  },
  {
    name: 'loadScenario x11',
    run: () => {
      const all = loadAllScenarios();
      if (!all.ok || all.value.length !== 11) throw new Error('scenario load failed');
    },
  },
];

function nearestRank(sorted: number[], percentile: number): number {
  const index = Math.ceil((percentile / 100) * sorted.length) - 1;
  return sorted[Math.max(0, index)] ?? 0;
}

async function main(): Promise<void> {
  const results: Array<{
    name: string;
    runs: number;
    warmups: number;
    p50Ms: number;
    p95Ms: number;
    meanMs: number;
  }> = [];
  for (const op of ops) {
    for (let i = 0; i < WARMUPS; i++) await op.run();
    const samples: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const start = performance.now();
      await op.run();
      samples.push(performance.now() - start);
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    results.push({
      name: op.name,
      runs: RUNS,
      warmups: WARMUPS,
      p50Ms: nearestRank(sorted, 50),
      p95Ms: nearestRank(sorted, 95),
      meanMs: mean,
    });
  }
  const env = {
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    cpu: `${(await import('node:os')).cpus()[0]?.model ?? 'unknown'}`,
    runs: RUNS,
    warmups: WARMUPS,
    generatedAt: new Date().toISOString(),
  };
  const payload = { env, ops: results };
  const outDir = import.meta.dir;
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  const csv = [
    'name,runs,warmups,p50Ms,p95Ms,meanMs',
    ...results.map(
      (r) =>
        `${r.name},${r.runs},${r.warmups},${r.p50Ms.toFixed(4)},${r.p95Ms.toFixed(4)},${r.meanMs.toFixed(4)}`,
    ),
    '',
  ].join('\n');
  writeFileSync(join(outDir, 'results.csv'), csv, 'utf8');
  console.log(`env: bun ${env.bun} on ${env.platform} (${env.arch})`);
  for (const r of results) {
    console.log(
      `${r.name}: p50 ${r.p50Ms.toFixed(3)} ms, p95 ${r.p95Ms.toFixed(3)} ms, mean ${r.meanMs.toFixed(3)} ms`,
    );
  }
  console.log(`wrote ${join(outDir, 'results.json')} and ${join(outDir, 'results.csv')}`);
  rmSync(tempDir, { recursive: true, force: true });
}

await main();
