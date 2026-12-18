# Fixture scenarios

Eleven recorded LangGraph scenarios. Each directory holds old.json and new.json graph specs,
a recording.json paused thread captured by a real MemorySaver run of the old spec, and an
expected.json oracle asserting the verdict and the replay evidence. The table below is built
from the 11 expected.json files (regenerate with bun scripts/gen-fixtures.ts).

| scenario | change kind | rule id | breaking | resumed | reexecutions | key divergence |
| --- | --- | --- | --- | --- | --- | --- |
| add-early-effect | add-early-side-effect | RG-EARLY-EFFECT | yes | yes | 0 | - |
| add-node-safe | add-node | RG-ADDITIVE | no | yes | 0 | - |
| add-optional-field | add-optional-field | RG-ADDITIVE | no | yes | 0 | - |
| approval-payment-rerun | rewrite-edge | RG-EDGE | yes | yes | 1 | - |
| change-reducer | change-reducer | RG-REDUCER | yes | yes | 0 | reducer changed for field items |
| delete-node | delete-node | RG-DELETE | yes | yes | 0 | missing side effect: order-pay-delete-node |
| move-interrupt | move-interrupt | RG-INTERRUPT-MOVE | yes | yes | 0 | - |
| narrow-state-type | narrow-state-type | RG-STATE-TIGHTEN | yes | no | 0 | state field items declares type string but the recorded value has shape array |
| remove-state-field | remove-state-field | RG-STATE-TIGHTEN | yes | no | 0 | state field items missing from new spec |
| rename-node | rename-node | RG-RENAME | yes | no | 0 | checkpoint.next names a node absent from the new spec |
| rewrite-edge | rewrite-edge | RG-EDGE | yes | yes | 0 | missing side effect: order-pay-rewrite-edge |
