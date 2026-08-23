import { setTimeout as delay } from 'node:timers/promises'
import type { AgentInboxMessage, Task } from '@sciforge/collaboration-contracts'
import type {
  BCInboxOutcome,
  CollaborationBCNodePort
} from '@sciforge/domain-collaboration/bc-node-port'
import { Coordinator } from './coordinator.js'
import {
  AgentCoordinatorPlanner,
  NoCoordinatorActionError
} from './coordinator-planner.js'
import {
  FileCoordinatorPlanStore,
  type CoordinatorPlanRecord
} from './coordinator-plan-store.js'
import { ExecutionFenceError } from './execution-fence.js'
import { FileWorkerJournal, workerKey } from './journal.js'
import { ManualRecoveryRequiredError, WorkerRunner } from './worker-runner.js'

export type BCRuntimeStatus = Readonly<{
  active: boolean
  connected: boolean
  agentId?: string
  runningWorkerExecutions: number
  pendingWorkerExecutions: number
  pendingCoordinatorPlans: number
}>

export type BCRuntimeOptions = Readonly<{
  node: CollaborationBCNodePort
  journal: FileWorkerJournal
  coordinatorPlans: FileCoordinatorPlanStore
  coordinator: Coordinator
  workerRunner: WorkerRunner
  plannerFor(message: AgentInboxMessage): AgentCoordinatorPlanner
  now?: () => Date
  confirmationTtlMs?: number
  workerRetryDelayMs?: number
  coordinatorRetryDelayMs?: number
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
}>

export class BCRuntime {
  private unregister: (() => void) | null = null
  private abortController: AbortController | null = null
  private readonly workers = new Map<string, Readonly<{
    controller: AbortController
    work: Promise<void>
  }>>()
  private readonly projectTails = new Map<string, Promise<BCInboxOutcome>>()
  private readonly now: () => Date
  private readonly confirmationTtlMs: number
  private readonly workerRetryDelayMs: number
  private readonly coordinatorRetryDelayMs: number
  private coordinatorRecovery: Promise<void> | null = null

  constructor(private readonly options: BCRuntimeOptions) {
    this.now = options.now ?? (() => new Date())
    this.confirmationTtlMs = options.confirmationTtlMs ?? 24 * 60 * 60 * 1_000
    this.workerRetryDelayMs = options.workerRetryDelayMs ?? 15_000
    this.coordinatorRetryDelayMs = options.coordinatorRetryDelayMs ?? 15_000
    if (!Number.isSafeInteger(this.confirmationTtlMs) || this.confirmationTtlMs <= 0) {
      throw new Error('Coordinator confirmation TTL must be a positive integer.')
    }
    if (!Number.isSafeInteger(this.workerRetryDelayMs) || this.workerRetryDelayMs <= 0) {
      throw new Error('Worker retry delay must be a positive integer.')
    }
    if (!Number.isSafeInteger(this.coordinatorRetryDelayMs) || this.coordinatorRetryDelayMs <= 0) {
      throw new Error('Coordinator retry delay must be a positive integer.')
    }
  }

  async activate(): Promise<void> {
    if (this.unregister) throw new Error('B runtime is already active.')
    await this.options.coordinator.recoverPendingWrites().catch((error) => {
      this.options.log?.('warn', `Coordinator outbox recovery deferred: ${safeError(error)}`)
    })
    await this.options.workerRunner.recoverPendingWrites().catch((error) => {
      this.options.log?.('warn', `Worker outbox recovery deferred: ${safeError(error)}`)
    })
    const controller = new AbortController()
    this.abortController = controller
    this.unregister = this.options.node.register((message, signal) => (
      this.enqueue(message, AbortSignal.any([signal, controller.signal]))
    ))
    for (const entry of await this.options.journal.entries()) {
      if (entry.phase === 'succeeded' || entry.phase === 'failed' || entry.phase === 'manual_recovery') continue
      this.startWorker(entry.taskId, entry.executionId)
    }
    await this.resumeCoordinatorPlans()
    this.coordinatorRecovery = this.runCoordinatorRecovery(controller.signal)
    this.options.node.wake()
  }

  async dispose(): Promise<void> {
    const unregister = this.unregister
    if (!unregister) return
    this.unregister = null
    unregister()
    this.abortController?.abort(new Error('B runtime disposed.'))
    this.abortController = null
    for (const worker of this.workers.values()) worker.controller.abort(new Error('B runtime disposed.'))
    await Promise.allSettled([
      ...(this.coordinatorRecovery ? [this.coordinatorRecovery] : []),
      ...[...this.workers.values()].map((worker) => worker.work),
      ...this.projectTails.values()
    ])
    this.workers.clear()
    this.projectTails.clear()
    this.coordinatorRecovery = null
  }

  async status(): Promise<BCRuntimeStatus> {
    const [principal, workerEntries, plans] = await Promise.all([
      this.options.node.current().catch(() => undefined),
      this.options.journal.entries(),
      this.options.coordinatorPlans.list()
    ])
    return {
      active: this.unregister !== null,
      connected: principal?.connected ?? false,
      ...(principal ? { agentId: principal.agentId } : {}),
      runningWorkerExecutions: this.workers.size,
      pendingWorkerExecutions: workerEntries.filter((entry) => (
        entry.phase !== 'succeeded' && entry.phase !== 'failed' && entry.phase !== 'manual_recovery'
      )).length,
      pendingCoordinatorPlans: plans.filter((plan) => plan.state !== 'completed').length
    }
  }

  async failManualRecovery(input: Readonly<{
    taskId: string
    executionId: string
    journalUpdatedAt: string
  }>): Promise<Task> {
    return this.options.workerRunner.failManualRecovery(
      input.taskId,
      input.executionId,
      input.journalUpdatedAt
    )
  }

  async retryFailedTask(input: Readonly<{
    taskId: string
    executionId: string
  }>): Promise<Task> {
    return this.options.coordinator.retryFailedTask(input.taskId, input.executionId)
  }

  private enqueue(message: AgentInboxMessage, signal: AbortSignal): Promise<BCInboxOutcome> {
    const projectId = projectIdFor(message)
    if (!projectId) return this.handle(message, signal)
    const previous = this.projectTails.get(projectId) ?? Promise.resolve({ status: 'completed' as const })
    const work = previous.then(
      () => this.handle(message, signal),
      () => this.handle(message, signal)
    )
    this.projectTails.set(projectId, work)
    const cleanup = () => {
      if (this.projectTails.get(projectId) === work) this.projectTails.delete(projectId)
    }
    void work.then(cleanup, cleanup)
    return work
  }

  private async handle(message: AgentInboxMessage, signal: AbortSignal): Promise<BCInboxOutcome> {
    if (signal.aborted) return { status: 'retry', safeCode: 'bc_aborted' }
    try {
      await this.options.coordinator.recoverPendingWrites()
    } catch (error) {
      this.options.log?.('warn', `Coordinator outbox recovery failed: ${safeError(error)}`)
      return { status: 'retry', safeCode: 'coordinator_outbox_recovery_failed' }
    }
    const payload = message.payload
    if (payload.type === 'task.offered') {
      await this.options.workerRunner.queue(payload.taskId, payload.executionId)
      this.startWorker(payload.taskId, payload.executionId)
      return { status: 'completed' }
    }
    if (payload.type === 'task.cancelled') {
      this.abortWorker(payload.taskId, payload.executionId, 'A cancelled the Task execution.')
      return { status: 'completed' }
    }
    if (payload.type === 'task.updated' && isTerminal(payload.status)) {
      this.abortWorker(payload.taskId, payload.executionId, `A moved the Task to ${payload.status}.`)
    }
    const projectId = projectIdFor(message)
    if (!projectId || !isCoordinatorTrigger(message)) return { status: 'completed' }
    try {
      if (payload.type === 'human.answer.received') {
        const match = await this.options.coordinatorPlans.findByHumanRequestId(payload.answer.humanRequestId)
        if (!match) {
          const completion = await this.options.coordinator.completeProjectFromAnswer({
            projectId,
            humanRequestId: payload.answer.humanRequestId,
            requestRevision: payload.answer.requestRevision,
            decision: payload.answer.decision,
            confirmationId: payload.answer.confirmationId
          })
          if (!completion.needsPlan) return { status: 'completed' }
        } else {
          if (match.record.plan.projectId !== projectId) {
            throw new Error('Task proposal confirmation targets a different Project Plan.')
          }
          if (payload.answer.decision === null) {
            throw new Error('Task proposal confirmation requires an explicit approve or reject decision.')
          }
          const persisted = await this.options.coordinatorPlans.recordAnswer(
            payload.answer.humanRequestId,
            { decision: payload.answer.decision, confirmationId: payload.answer.confirmationId },
            this.now().toISOString()
          )
          const action = persisted.record.taskActions[persisted.taskIndex]!
          if (action.state === 'rejected' || action.state === 'created') return { status: 'completed' }
          if (action.state !== 'approved' || !action.confirmationId) {
            throw new Error('Approved Task proposal confirmation was not durably recorded.')
          }
          const proposal = persisted.record.plan.tasks[persisted.taskIndex]!
          const [created] = await this.options.coordinator.createTasks(projectId, [{
            ...proposal,
            confirmationId: action.confirmationId
          }])
          if (!created) throw new Error('A did not return the created Task.')
          await this.options.coordinatorPlans.recordCreatedTask(
            persisted.record.sourceInboxMessageId,
            persisted.taskIndex,
            created.taskId,
            this.now().toISOString()
          )
          return { status: 'completed' }
        }
      }

      if (payload.type === 'project_record.submitted') {
        const review = await this.options.coordinator.reviewProjectRecord({
          projectId,
          projectRecordId: payload.projectRecordId,
          sourceInboxMessageId: message.inboxMessageId,
          expiresAt: new Date(this.now().getTime() + this.confirmationTtlMs).toISOString()
        })
        if (review.awaitingOwnerReview) {
          return { status: 'retry', safeCode: 'owner_summary_review_required' }
        }
        if (!review.needsPlan) return { status: 'completed' }
      }

      let record = await this.options.coordinatorPlans.get(message.inboxMessageId)
      if (!record) {
        const plan = await this.options.coordinator.plan(projectId, this.options.plannerFor(message))
        record = await this.options.coordinatorPlans.save(
          message.inboxMessageId,
          plan,
          this.now().toISOString()
        )
      }
      if (record.state !== 'completed') await this.advanceCoordinatorPlan(record)
      return { status: 'completed' }
    } catch (error) {
      if (error instanceof NoCoordinatorActionError) return { status: 'completed' }
      if (signal.aborted) return { status: 'retry', safeCode: 'bc_aborted' }
      this.options.log?.('warn', safeError(error))
      return { status: 'retry', safeCode: 'coordinator_processing_failed' }
    }
  }

  private async advanceCoordinatorPlan(initialRecord: CoordinatorPlanRecord): Promise<void> {
    let record = initialRecord
    const { view } = await this.options.coordinator.context(record.plan.projectId)
    for (const action of record.taskActions) {
      if (action.state !== 'awaiting_confirmation' || !action.humanRequestId) continue
      const authoritative = view.humanRequests.find((request) => (
        request.humanRequestId === action.humanRequestId
      ))
      if (authoritative?.status !== 'cancelled' && authoritative?.status !== 'expired') continue
      record = await this.options.coordinatorPlans.retryConfirmationRequest(
        record.sourceInboxMessageId,
        action.taskIndex,
        action.humanRequestId,
        this.now().toISOString()
      )
    }
    for (const action of record.taskActions) {
      if (action.state !== 'awaiting_request') continue
      const proposal = record.plan.tasks[action.taskIndex]!
      const expiresAt = new Date(this.now().getTime() + this.confirmationTtlMs).toISOString()
      const request = await this.options.coordinator.requestTaskProposalConfirmation({
        projectId: record.plan.projectId,
        proposal,
        proposalOrdinal: action.taskIndex,
        requestAttempt: action.confirmationAttempt,
        sourceInboxMessageId: record.sourceInboxMessageId,
        targetUserId: view.project.ownerUserId,
        prompt: `Approve Task proposal "${proposal.title}" for Agent ${proposal.assigneeAgentId}?`,
        requiredAssurance: 'verified',
        expiresAt
      })
      if (request.confirmableAction?.kind !== 'tasks.create') {
        throw new Error('A returned HumanNeeded without the Task proposal digest.')
      }
      record = await this.options.coordinatorPlans.recordConfirmationRequest(
        record.sourceInboxMessageId,
        action.taskIndex,
        {
          humanRequestId: request.humanRequestId,
          revision: request.revision,
          expiresAt: request.expiresAt,
          proposalDigest: request.confirmableAction.proposalDigest
        },
        this.now().toISOString()
      )
    }
  }

  private async resumeCoordinatorPlans(): Promise<void> {
    for (const record of await this.options.coordinatorPlans.list()) {
      if (record.state === 'completed') continue
      try {
        await this.advanceCoordinatorPlan(record)
      } catch (error) {
        this.options.log?.('warn', `Coordinator plan recovery deferred: ${safeError(error)}`)
      }
    }
  }

  private async runCoordinatorRecovery(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await delay(this.coordinatorRetryDelayMs, undefined, { signal })
      } catch {
        return
      }
      await this.options.coordinator.recoverPendingWrites().catch((error) => {
        this.options.log?.('warn', `Coordinator outbox recovery deferred: ${safeError(error)}`)
      })
      await this.resumeCoordinatorPlans()
    }
  }

  private startWorker(taskId: string, executionId: string): void {
    const key = workerKey(taskId, executionId)
    if (this.workers.has(key)) return
    const controller = new AbortController()
    const work = this.runWorkerUntilSettled(taskId, executionId, controller.signal)
      .finally(() => {
        if (this.workers.get(key)?.work === work) this.workers.delete(key)
      })
    this.workers.set(key, { controller, work })
  }

  private async runWorkerUntilSettled(
    taskId: string,
    executionId: string,
    signal: AbortSignal
  ): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.options.workerRunner.run(taskId, executionId, signal)
        return
      } catch (error) {
        if (error instanceof ManualRecoveryRequiredError || error instanceof ExecutionFenceError) {
          this.options.log?.('warn', safeError(error))
          return
        }
        if (signal.aborted) return
        this.options.log?.('error', safeError(error))
        try {
          await delay(this.workerRetryDelayMs, undefined, { signal })
        } catch {
          return
        }
      }
    }
  }

  private abortWorker(taskId: string, executionId: string, reason: string): void {
    this.workers.get(workerKey(taskId, executionId))?.controller.abort(new Error(reason))
  }
}

function projectIdFor(message: AgentInboxMessage): string | undefined {
  return message.payload.type === 'human.answer.received'
    ? message.payload.answer.projectId
    : 'projectId' in message.payload
      ? message.payload.projectId
      : undefined
}

function isCoordinatorTrigger(message: AgentInboxMessage): boolean {
  return [
    'project.started',
    'project.input.received',
    'coordinator.transferred',
    'project_record.submitted',
    'human.answer.received',
    'task.updated'
  ].includes(message.payload.type)
}

function isTerminal(status: string): boolean {
  return ['succeeded', 'failed', 'cancelled', 'rejected'].includes(status)
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : 'B runtime operation failed.')
    .replace(/\b(?:Bearer|Basic)\s+\S+/giu, '[REDACTED]')
    .slice(0, 2_000)
}
