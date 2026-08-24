# Project Coordinator and Worker Runner

`@sciforge/domain-project-coordinator` is the independently owned B domain
package. Its Coordinator, Worker Runner, durable journal/outbox, public
contracts, backend entrypoint, and optional renderer entrypoint are released at
one package version. Installing or removing B uses the standard domain manifest
and generated composition path; the host does not contain a B-specific feature
map.

## Responsibilities

- Read A's authoritative Project coordination view and capability directory.
- Use the Host Agent Runtime to turn a Project goal into a structured Plan,
  Task proposals, Worker recommendations, and recommendation reasons.
- Route owner-governed decisions through A `HumanNeeded` and immutable
  confirmations before creating, retrying, reassigning, cancelling, accepting,
  or completing governed work.
- Run assigned Tasks locally through the Worker Runner while keying locks,
  recovery, and journal state by `(taskId, executionId)`.
- Recheck the current A execution fence before progress, ResourceRef, and
  terminal writes; replay an uncertain A write only with the same idempotency
  key and payload.
- Submit successful work only as `StructuredTaskResult`, containing summary,
  criterion evidence, A ResourceRef IDs, and an optional log summary.

## Project Creation And UI

Project creation follows the canonical Agent Runtime natural-language
capability. B does not ship or retain a second manual Project-creation form.

The optional B renderer is a view and decision surface for Project state, Plan,
members and Workers, recommendation reasons, HumanNeeded requests, Tasks,
Project Records, and close-out state. It does not become a second source of
Project or Task truth. The Project owner remains the human decision-maker for
initial dispatch, reassignment or cancellation, result acceptance, and final
close-out.

## A/C/E Boundaries

- A owns Cloud Project, Task/execution, ResourceRef, HumanNeeded,
  confirmation, receipt, and ProjectRecord truth.
- C owns Principal/credential, Device and Agent identity, Cloud transport,
  Inbox delivery, and the public `collaboration.bc-node` service used by B.
- E owns Content Space materialization and file transfer. B uses E only through
  its public port and keeps provider tokens, local handles, paths, and file
  bodies out of A.

Real-cloud verification has completed one uninterrupted formal path from a
natural-language Project goal through Coordinator planning, HumanNeeded Owner
approval, confirmed Task creation, an independent Linux Worker, AgentRuntime,
StructuredTaskResult, Owner result and summary acceptance, and confirmed
Project completion. The real E provider was not exercised by that no-file Task:
B currently validates its E public port composition with a mock implementation.
Automated tests cover the complete state machine, durable replay,
stale-execution fencing, cancellation, and recovery boundaries.

## Verification Snapshot

- B package tests: 53 passed.
- C package tests: 47 passed.
- Generated domain composition freshness check: passed.
- Capability governance check: passed.

See `docs/bc-final-design-and-delivery-status.zh-CN.md` for the complete design,
verified scope, and remaining integration work.
