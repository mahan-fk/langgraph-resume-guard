#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { Command, CommanderError } from 'commander';
import { loadRecordingsDir, specFromJson } from '../adapters/spec-io';
import { diff } from '../core/differ';
import { runGuard } from '../core/guard';
import type { ChangeVerdict, GraphSpec } from '../core/types';

class UsageError extends Error {}

function loadSpecFile(path: string): GraphSpec {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new UsageError(`cannot read spec file ${path}`);
  }
  const result = specFromJson(text);
  if (!result.ok) throw new UsageError(`invalid spec in ${path}: ${result.error}`);
  return result.value;
}

function verdictLine(verdict: ChangeVerdict): string {
  return `${verdict.breaking ? 'BREAKING' : 'SAFE'} ${verdict.ruleId} ${verdict.kind}: ${verdict.evidence}`;
}

const program = new Command();

program
  .name('langgraph-resume-guard')
  .description('Pre-merge guard for LangGraph (v1) graph changes')
  .version('0.1.0');

const diffCommand = program
  .command('diff')
  .description('Classify the changes between two graph specs (informational)')
  .argument('<old>', 'old graph spec JSON file')
  .argument('<new>', 'new graph spec JSON file')
  .action((oldPath: string, newPath: string) => {
    const oldSpec = loadSpecFile(oldPath);
    const newSpec = loadSpecFile(newPath);
    const verdicts = diff(oldSpec, newSpec, { recordings: [] });
    for (const verdict of verdicts) console.log(verdictLine(verdict));
    const breaking = verdicts.filter((verdict) => verdict.breaking).length;
    console.log(
      `${verdicts.length} changes (${breaking} breaking, ${verdicts.length - breaking} safe)`,
    );
  });

const checkCommand = program
  .command('check')
  .description('Guard a spec change against recorded paused threads')
  .argument('<old>', 'old graph spec JSON file')
  .argument('<new>', 'new graph spec JSON file')
  .requiredOption('--recordings <dir>', 'directory containing only ThreadRecording JSON files')
  .action(async (oldPath: string, newPath: string, options: { recordings: string }) => {
    const oldSpec = loadSpecFile(oldPath);
    const newSpec = loadSpecFile(newPath);
    const loaded = loadRecordingsDir(options.recordings);
    if (!loaded.ok) {
      throw new UsageError(
        `recordings directory must contain only ThreadRecording files: ${loaded.error}`,
      );
    }
    const outcome = await runGuard(oldSpec, newSpec, loaded.value);
    for (const verdict of outcome.verdicts) console.log(verdictLine(verdict));
    console.log(outcome.summary);
    for (const line of outcome.threadLines) console.log(line);
    if (outcome.status === 'FAIL') process.exitCode = 1;
  });

// exitOverride must cover the subcommands too: an error raised inside the diff
// or check command would otherwise take commander's default process.exit(1).
diffCommand.exitOverride();
checkCommand.exitOverride();
program.exitOverride();

try {
  await program.parseAsync(process.argv);
} catch (cause) {
  if (cause instanceof CommanderError) {
    if (
      cause.code === 'commander.help' ||
      cause.code === 'commander.helpDisplayed' ||
      cause.code === 'commander.version' ||
      cause.code === 'commander.versionDisplayed'
    ) {
      process.exit(0);
    }
    console.error(cause.message);
    process.exit(2);
  }
  if (cause instanceof UsageError) {
    console.error(`error: ${cause.message}`);
    process.exit(2);
  }
  console.error(`error: ${cause instanceof Error ? cause.message : String(cause)}`);
  process.exit(2);
}
