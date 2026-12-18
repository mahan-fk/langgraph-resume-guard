# Security

## No network access

The guard makes no network calls. No module under `src/` imports a fetch, HTTP, or socket library; the tool works fully offline. The replay harness runs graphs against a real in-memory checkpointer with synthesized node bodies: side effects are recorded as idempotency-key strings in an execution journal and never dispatched to a real payment provider, mailer, or database.

## No secrets

The codebase reads no credentials, no tokens, and no `.env` files, and there is nothing in this repository that needs rotating or guarding. The only environment variables anywhere are the two bench tuning knobs `BENCH_RUNS` and `BENCH_WARMUPS`; the library and CLI code under `src/` read none. The bench harness records the environment it ran under (bun version, platform, arch, cpu model, run counts, a generatedAt timestamp) into `bench/results.json` and nothing else.

## Fixtures and recordings are data

Everything under `fixtures/` is structural data: the recorded state values are node names stamped by the synthesized harness nodes (for example `plan: "planner"`, `items: ["planner"]`), never realistic payloads, personal data, or credentials. Spec and recording files are parsed with strict validation (every declared field type-checked, duplicate names, keys and edges rejected, all problems listed in one message) and are never executed as code. The JSONL loaders are equally strict: one recording per line, every line fully validated, one bad line fails the whole file.

## Attack surface

The CLI takes two spec paths and a recordings directory and reads only those. Malformed input is a validation error (exit 2), not an exception. A hostile recordings directory could still contain very large JSON files, so the practical worst case of feeding untrusted input is local CPU and memory use during parsing, not code execution; there is no eval, no dynamic import of user-controlled paths, and no shell invocation in the library. Thread ids come either from the recording's own fields or, on the capture side, from `crypto.randomUUID()` prefixes, so no untrusted string is ever used as an identifier beyond the recording's own fields.

## Reporting

Security issues follow standard responsible disclosure for an MIT-licensed open-source tool; there is no telemetry or crash reporting built in to leak anything from.
