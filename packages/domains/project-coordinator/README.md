# Project Coordinator and Worker Runner

Backend-only B package. It owns Coordinator planning/validation, Worker execution,
and durable journal/outbox behavior. It consumes ports owned by A (Cloud), C
(current Principal), and E (portable Content Space materialization and transfer).

Desktop lifecycle composition consumes C's public `collaboration.bc-node` service.
Task offers are durably queued before Inbox ACK, then executed in the background.
Coordinator plans are generated with stable Host Agent directives. B uses A's
public proposal-digest helper to create the exact confirmation binding.

The Worker journal and lock identity is `(taskId, executionId)`. Agent start and
upload-start markers are persisted before side effects, so recovery cannot rerun
an Agent or duplicate an upload whose outcome is unknown. Every A progress,
ResourceRef, and terminal write checks the current execution fence before send.

An execution whose Agent completion is unknown remains in `manual_recovery` until
an operator explicitly confirms `project.worker.manual-recovery.fail`. The command
requires the exact inspected journal timestamp, rechecks the A execution and
assignee fence, and durably transitions only that execution to `failed`; it never
starts the Agent again. After A records the failure, the Coordinator may explicitly
confirm `project.coordinator.task.retry`. That command accepts only the current
failed execution and asks A to create the replacement execution on the same Worker.
Timeout recovery replays only the exact durable retry key and payload so A's
idempotency receipt, rather than B-side inference, resolves the outcome.

Task proposal confirmation calls `human.needed.create` with the digest produced by
`@sciforge/collaboration-contracts`. This package does not copy A Server hashing logic.
