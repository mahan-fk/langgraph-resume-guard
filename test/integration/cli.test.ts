import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const CLI = join(ROOT, 'src', 'cli', 'index.ts');
const SCENARIOS = join(ROOT, 'fixtures', 'scenarios');

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('bun', [CLI, ...args], { encoding: 'utf8', cwd: ROOT });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function recordingsDirFor(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'lrg-cli-'));
  tempDirs.push(dir);
  copyFileSync(join(SCENARIOS, name, 'recording.json'), join(dir, 'recording.json'));
  return dir;
}

describe('cli diff', () => {
  const addNode = join(SCENARIOS, 'add-node-safe');
  const rename = join(SCENARIOS, 'rename-node');

  test('diff is informational and exits 0', () => {
    const result = runCli(['diff', join(addNode, 'old.json'), join(addNode, 'new.json')]);
    expect(result.status).toBe(0);
  });
  test('diff counts safe changes', () => {
    const result = runCli(['diff', join(addNode, 'old.json'), join(addNode, 'new.json')]);
    expect(result.stdout).toContain('1 changes (0 breaking, 1 safe)');
  });
  test('diff still exits 0 for a breaking rename', () => {
    const result = runCli(['diff', join(rename, 'old.json'), join(rename, 'new.json')]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('BREAKING RG-RENAME rename-node');
  });
  test('diff summarizes breaking changes', () => {
    const result = runCli(['diff', join(rename, 'old.json'), join(rename, 'new.json')]);
    expect(result.stdout).toContain('1 changes (1 breaking, 0 safe)');
  });
  test('diff of identical specs reports zero changes', () => {
    const result = runCli(['diff', join(addNode, 'old.json'), join(addNode, 'old.json')]);
    expect(result.stdout).toContain('0 changes (0 breaking, 0 safe)');
  });
  test('diff exits 2 on an unreadable spec', () => {
    const result = runCli(['diff', join(ROOT, 'nope.json'), join(addNode, 'new.json')]);
    expect(result.status).toBe(2);
  });
  test('diff exits 2 on an invalid spec', () => {
    const result = runCli([
      'diff',
      join(SCENARIOS, 'add-node-safe', 'recording.json'),
      join(addNode, 'new.json'),
    ]);
    expect(result.status).toBe(2);
  });
});

describe('cli check', () => {
  test('a safe change passes with zero thread lines', () => {
    const name = 'add-node-safe';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      recordingsDirFor(name),
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('GUARD: PASS');
    expect(result.stdout).toContain('0 forced replays');
    expect(result.stdout.includes('thread ')).toBe(false);
  });
  test('a rename fails the guard with a thread line', () => {
    const name = 'rename-node';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      recordingsDirFor(name),
    ]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('GUARD: FAIL');
    expect(result.stdout).toContain('BREAKING');
    expect(result.stdout).toContain(`thread t-${name}`);
  });
  test('the rename thread line reports the stall', () => {
    const name = 'rename-node';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      recordingsDirFor(name),
    ]);
    expect(result.stdout).toContain('STALL');
    expect(result.stdout).toContain('checkpoint.next names a node absent from the new spec');
  });
  test('rewrite-edge surfaces the missing side effect', () => {
    const name = 'rewrite-edge';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      recordingsDirFor(name),
    ]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('missing side effect: order-pay-rewrite-edge');
  });
  test('the double payment rerun is reported', () => {
    const name = 'approval-payment-rerun';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      recordingsDirFor(name),
    ]);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('reexecutions=1');
  });
  test('a recordings directory with non recordings exits 2', () => {
    const name = 'add-node-safe';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      join(SCENARIOS, name),
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('recordings directory must contain only ThreadRecording files');
  });
  test('a missing recordings option exits 2', () => {
    const name = 'add-node-safe';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
    ]);
    expect(result.status).toBe(2);
  });
  test('a nonexistent recordings directory exits 2', () => {
    const name = 'add-node-safe';
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      join(tmpdir(), 'lrg-missing-dir'),
    ]);
    expect(result.status).toBe(2);
  });
  test('an empty recordings directory passes a safe change', () => {
    const name = 'add-node-safe';
    const emptyDir = mkdtempSync(join(tmpdir(), 'lrg-empty-'));
    tempDirs.push(emptyDir);
    const result = runCli([
      'check',
      join(SCENARIOS, name, 'old.json'),
      join(SCENARIOS, name, 'new.json'),
      '--recordings',
      emptyDir,
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('GUARD: PASS');
  });
  test('help exits 0 with usage text', () => {
    const result = runCli(['--help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Usage');
  });
  test('an unknown command exits 2', () => {
    const result = runCli(['frobnicate']);
    expect(result.status).toBe(2);
  });
  test('missing arguments exit 2', () => {
    const result = runCli(['diff', 'only-one-arg']);
    expect(result.status).toBe(2);
  });
});
