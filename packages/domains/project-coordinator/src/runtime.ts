import { setTimeout as delay } from 'node:timers/promises'
import type {
  AgentInboxMessage,
  HumanAnswer,
  HumanNeeded,
  Project,
  ProjectCapabilityDirectory,
  ProjectRecord,
  RestResponse,
  Task,
  WorkerRequirement
} from '@sciforge/collaboration-contracts'
import type {
  BCInboxOutcome,
  CollaborationBCNodePort
} from '@sciforge/domain-collaboration/bc-node-port'
import { Coordinator } from './coordinator.js'
import { operationKey, operationRequestId } from './cloud.js'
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
import {
  projectCoordinatorWorkspaceSchema,
  type ProjectCoordinatorHumanAnswer,
  type ProjectCoordinatorProjectCreate,
  type ProjectCoordinatorProjectResume,
  type ProjectCoordinatorRecordReview,
  type ProjectCoordinatorTaskIntervention,
  type ProjectCoordinatorWorkspace,
  type ProjectWorkerAdmissionModeUpdate,
  type ProjectWorkerTaskDecision
} from './contract.js'
import { validateTaskResultRecord } from './project-completion.js'
import { WorkerAdmissionSettings } from './worker-admission-settings.js'
import { ManualRecoveryRequiredError, WorkerRunner } from './worker-runner.js'

export type BCRuntimeStatus = Readonly<{
  active: boolean
  connected: boolean
  userId?: string
  agentId?: string
  runningWorkerExecutions: number
  pendingWorkerExecutions: number
  offeredWorkerExecutions: number
  workerAdmissionMode: 'manual' | 'automatic'
  pendingCoordinatorPlans: number
}>

export type BCRuntimeOptions = Readonly<{
  node: CollaborationBCNodePort
  journal: FileWorkerJournal
  coordinatorPlans: FileCoordinatorPlanStore
  coordinator: Coordinator
  workerRunner: WorkerRunner
  workerAdmissionSettings?: Pick<WorkerAdmissionSettings, 'mode' | 'setMode'>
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
  private readonly workerAdmissionSettings: Pick<WorkerAdmissionSettings, 'mode' | 'setMode'>

  constructor(private readonly options: BCRuntimeOptions) {
    this.now = options.now ?? (() => new Date())
    this.confirmationTtlMs = options.confirmationTtlMs ?? 24 * 60 * 60 * 1_000
    this.workerRetryDelayMs = options.workerRetryDelayMs ?? 15_000
    this.coordinatorRetryDelayMs = options.coordinatorRetryDelayMs ?? 15_000
    this.workerAdmissionSettings = options.workerAdmissionSettings ?? {
      mode: async () => 'manual',
      setMode: async (mode) => mode
    }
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
    const admissionMode = await this.workerAdmissionSettings.mode()
    for (const entry of await this.options.journal.entries()) {
      if (entry.phase === 'offered') {
        if (admissionMode === 'automatic') {
          await this.acceptWorkerTask(entry.taskId, entry.executionId).catch((error) => {
            this.options.log?.('warn', `Automatic Worker admission failed: ${safeError(error)}`)
          })
        }
        continue
      }
      if (
        entry.phase === 'succeeded' || entry.phase === 'failed' || entry.phase === 'rejected' ||
        entry.phase === 'manual_recovery'
      ) continue
      this.startWorker(entry.taskId, entry.executionId)
    }
    await this.resumeCoordinatorPlans()
    await this.resumeProjectFinalization()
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
    const [principal, workerEntries, plans, workerAdmissionMode] = await Promise.all([
      this.options.node.current().catch(() => undefined),
      this.options.journal.entries(),
      this.options.coordinatorPlans.list(),
      this.workerAdmissionSettings.mode()
    ])
    return {
      active: this.unregister !== null,
      connected: principal?.connected ?? false,
      ...(principal ? { userId: principal.userId } : {}),
      ...(principal ? { agentId: principal.agentId } : {}),
      runningWorkerExecutions: this.workers.size,
      pendingWorkerExecutions: workerEntries.filter((entry) => (
        entry.phase !== 'succeeded' && entry.phase !== 'failed' && entry.phase !== 'rejected' &&
        entry.phase !== 'manual_recovery'
      )).length,
      offeredWorkerExecutions: workerEntries.filter((entry) => entry.phase === 'offered').length,
      workerAdmissionMode,
      pendingCoordinatorPlans: plans.filter((plan) => plan.state !== 'completed').length
    }
  }

  async workspace(projectId?: string): Promise<ProjectCoordinatorWorkspace> {
    const [runtime, plans, workerEntries] = await Promise.all([
      this.status(),
      this.options.coordinatorPlans.list(),
      this.options.journal.entries()
    ])
    const workerTasks = await Promise.all(workerEntries.map(async (entry) => {
      const task = await this.options.workerRunner.inspectTask(entry.taskId).catch(() => undefined)
      return {
        ...(entry.projectId || task?.projectId ? { projectId: entry.projectId ?? task!.projectId } : {}),
        taskId: entry.taskId,
        executionId: entry.executionId,
        phase: entry.phase,
        updatedAt: entry.updatedAt,
        ...(task ? { task } : {}),
        currentExecution: task?.executionId === entry.executionId,
        ...(entry.recoveryReason ? { recoveryReason: entry.recoveryReason } : {})
      }
    }))
    const projectIds = [...new Set([
      ...(projectId ? [projectId] : []),
      ...plans.map((record) => record.plan.projectId)
    ])]
    const projects: ProjectCoordinatorWorkspace['projects'][number][] = []
    const unavailableProjects: ProjectCoordinatorWorkspace['unavailableProjects'][number][] = []
    for (const id of projectIds) {
      try {
        const view = await this.options.coordinator.coordinationView(id)
        let capabilities: ProjectCapabilityDirectory | undefined
        let capabilityError: string | undefined
        if (view.project.status === 'active') {
          try {
            capabilities = await this.options.coordinator.capabilityDirectory(id)
          } catch (error) {
            capabilityError = safeError(error)
          }
        }
        const projectPlans = plans.filter((record) => record.plan.projectId === id)
        projects.push({
          view,
          ...(capabilities ? { capabilities } : {}),
          ...(capabilityError ? { capabilityError } : {}),
          plans: projectPlans.map((record) => ({
            sourceInboxMessageId: record.sourceInboxMessageId,
            state: record.state,
            projectId: record.plan.projectId,
            basedOnProjectRevision: record.plan.basedOnProjectRevision,
            objective: record.plan.objective,
            tasks: record.plan.tasks.map((proposal) => ({
              ...proposal,
              recommendationReason: recommendationReason(
                proposal.assigneeAgentId,
                proposal.requiredCapabilities,
                capabilities,
                view.project.status
              )
            })),
            actions: record.taskActions.map((action) => ({
              taskIndex: action.taskIndex,
              state: action.state,
              ...(action.humanRequestId ? { humanRequestId: action.humanRequestId } : {}),
              ...(action.humanRequestExpiresAt ? { humanRequestExpiresAt: action.humanRequestExpiresAt } : {}),
              ...(action.taskId ? { taskId: action.taskId } : {})
            })),
            savedAt: record.savedAt,
            updatedAt: record.updatedAt
          })),
          resultSuggestions: view.records.flatMap((record) => {
            if (record.kind !== 'task_result' || !record.sourceTaskId) return []
            const valid = validateTaskResultRecord(view, record)
            return [{
              projectRecordId: record.projectRecordId,
              taskId: record.sourceTaskId,
              recommendation: valid ? 'accept' as const : 'redo' as const,
              reason: valid
                ? 'Execution fence and every completion-criterion evidence identifier match the authoritative Task.'
                : 'The result does not match the authoritative execution fence or complete criterion-evidence set; reject it and plan a redo.'
            }]
          })
        })
      } catch (error) {
        unavailableProjects.push({ projectId: id, message: safeError(error) })
      }
    }
    return projectCoordinatorWorkspaceSchema.parse({ runtime, workerTasks, projects, unavailableProjects })
  }

  async decideWorkerTask(input: ProjectWorkerTaskDecision): Promise<Task> {
    const task = input.decision === 'accepted'
      ? await this.options.workerRunner.acceptOffer(input.taskId, input.executionId)
      : await this.options.workerRunner.rejectOffer(input.taskId, input.executionId)
    if (input.decision === 'accepted') this.startWorker(input.taskId, input.executionId)
    this.options.node.wake()
    return task
  }

  async updateWorkerAdmissionMode(input: ProjectWorkerAdmissionModeUpdate): Promise<'manual' | 'automatic'> {
    const mode = await this.workerAdmissionSettings.setMode(input.mode)
    if (mode === 'automatic') {
      const offers = (await this.options.journal.entries()).filter((entry) => entry.phase === 'offered')
      for (const offer of offers) await this.acceptWorkerTask(offer.taskId, offer.executionId)
    }
    return mode
  }

  async createProject(input: ProjectCoordinatorProjectCreate, invocationId: string): Promise<Project> {
    const actor = await this.requirePrincipal()
    const memberUserIds = [...new Set([actor.userId, ...input.memberUserIds])]
    const key = operationKey(`owner-project-create:${invocationId}`)
    const project = expectOwnerEntity(await this.options.node.executeAsOwner({
      protocolVersion: '1.0', requestId: operationRequestId(key), idempotencyKey: key,
      type: 'project.create', ownerUserId: actor.userId,
      memberUserIds, coordinatorAgentId: actor.agentId,
      displayName: input.displayName, goal: input.goal, budget: input.budget
    }), 'project')
    this.options.node.wake()
    return project
  }

  async answerHumanRequest(input: ProjectCoordinatorHumanAnswer, invocationId: string): Promise<HumanAnswer> {
    await this.requirePrincipal()
    const key = operationKey(`owner-human-answer:${invocationId}`)
    const answer = expectOwnerEntity(await this.options.node.executeAsOwner({
      protocolVersion: '1.0', requestId: operationRequestId(key), idempotencyKey: key,
      type: 'human.answer', humanRequestId: input.humanRequestId,
      requestRevision: input.requestRevision, answer: input.answer, decision: input.decision
    }), 'human_answer')
    this.options.node.wake()
    return answer
  }

  async reviewProjectRecord(input: ProjectCoordinatorRecordReview, invocationId: string): Promise<ProjectRecord> {
    await this.requirePrincipal()
    const key = operationKey(`owner-project-record-review:${invocationId}`)
    const record = expectOwnerEntity(await this.options.node.executeAsOwner({
      protocolVersion: '1.0', requestId: operationRequestId(key), idempotencyKey: key,
      type: 'project_record.accept', projectRecordId: input.projectRecordId,
      expectedRevision: input.expectedRevision, decision: input.decision
    }), 'project_record')
    this.options.node.wake()
    return record
  }

  async resumeProject(input: ProjectCoordinatorProjectResume, invocationId: string): Promise<Project> {
    await this.requirePrincipal()
    const key = operationKey(`owner-project-resume:${invocationId}`)
    const project = expectOwnerEntity(await this.options.node.executeAsOwner({
      protocolVersion: '1.0', requestId: operationRequestId(key), idempotencyKey: key,
      type: 'project.transition', projectId: input.projectId,
      expectedRevision: input.expectedRevision, status: 'active'
    }), 'project')
    this.options.node.wake()
    return project
  }

  async requestTaskIntervention(input: ProjectCoordinatorTaskIntervention, invocationId: string): Promise<HumanNeeded> {
    await this.requirePrincipal()
    const request = await this.options.coordinator.requestTaskIntervention({
      ...input,
      operationId: invocationId,
      expiresAt: new Date(this.now().getTime() + this.confirmationTtlMs).toISOString()
    })
    this.options.node.wake()
    return request
  }

  private requirePrincipal() {
    return this.options.node.current()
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
      await this.options.workerRunner.offer(
        payload.projectId,
        payload.taskId,
        payload.executionId
      )
      if (await this.workerAdmissionSettings.mode() === 'automatic') {
        await this.acceptWorkerTask(payload.taskId, payload.executionId)
      }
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
          const completion = await this.options.coordinator.consumeConfirmedActionAnswer({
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
          // A rejection is new project input: use the answer event to build a fresh plan.
          if (action.state === 'created') return { status: 'completed' }
          if (action.state === 'rejected') {
            this.options.log?.('info', 'Owner rejected the Task proposal; starting a new planning round.')
          } else {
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
      }

      if (payload.type === 'project_record.submitted') {
        const review = await this.options.coordinator.reviewProjectRecord({
          projectId,
          projectRecordId: payload.projectRecordId,
          sourceInboxMessageId: message.inboxMessageId,
          expiresAt: new Date(this.now().getTime() + this.confirmationTtlMs).toISOString()
        })
        if (review.awaitingOwnerReview) {
          return { status: 'completed' }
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

  private async resumeProjectFinalization(): Promise<void> {
    const completedPlans = (await this.options.coordinatorPlans.list())
      .filter((record) => record.state === 'completed')
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    const recoveredProjects = new Set<string>()
    for (const record of completedPlans) {
      const projectId = record.plan.projectId
      if (recoveredProjects.has(projectId)) continue
      recoveredProjects.add(projectId)
      try {
        await this.options.coordinator.recoverProjectFinalization({
          projectId,
          sourceInboxMessageId: record.sourceInboxMessageId,
          expiresAt: new Date(this.now().getTime() + this.confirmationTtlMs).toISOString()
        })
      } catch (error) {
        this.options.log?.('warn', `Project finalization recovery deferred: ${safeError(error)}`)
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
      await this.resumeProjectFinalization()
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

  private async acceptWorkerTask(taskId: string, executionId: string): Promise<void> {
    await this.options.workerRunner.acceptOffer(taskId, executionId)
    this.startWorker(taskId, executionId)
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

function recommendationReason(
  assigneeAgentId: string,
  requirements: WorkerRequirement,
  directory: ProjectCapabilityDirectory | undefined,
  projectStatus: Project['status']
): string {
  if (!directory && projectStatus !== 'active') {
    return `This assignment was selected and approved while the Project was active; A does not expose a live capability directory for ${projectStatus} Projects.`
  }
  if (!directory) return 'The authoritative Worker capability directory is temporarily unavailable.'
  const agent = directory.agents.find((candidate) => candidate.agentId === assigneeAgentId)
  if (!agent) return 'Selected Agent is no longer present in the authoritative capability directory.'
  const details = [
    `${agent.displayName} is ${agent.status}`,
    `node=${agent.profile.nodeType}`,
    `os=${agent.profile.os}`
  ]
  if (requirements.capabilityIds.length > 0) {
    details.push(`matches capabilities ${requirements.capabilityIds.join(', ')}`)
  } else {
    details.push('requires no additional domain capability')
  }
  if (requirements.minGpuMemoryGB !== undefined) {
    details.push(`meets GPU memory >= ${requirements.minGpuMemoryGB} GB`)
  }
  if (requirements.vpnAccessIds.length > 0) {
    details.push(`matches VPN access ${requirements.vpnAccessIds.join(', ')}`)
  }
  if (requirements.slurmClusterIds.length > 0) {
    details.push(`matches Slurm access ${requirements.slurmClusterIds.join(', ')}`)
  }
  return `${details.join('; ')}. Profile expires at ${agent.profile.expiresAt}.`
}

function expectOwnerEntity(response: RestResponse, type: 'project'): Project
function expectOwnerEntity(response: RestResponse, type: 'human_answer'): HumanAnswer
function expectOwnerEntity(response: RestResponse, type: 'project_record'): ProjectRecord
function expectOwnerEntity(
  response: RestResponse,
  type: 'project' | 'human_answer' | 'project_record'
): Project | HumanAnswer | ProjectRecord {
  if (response.type === 'rest.error') {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  if (response.type !== 'rest.entity' || response.entity.type !== type) {
    throw new Error(`A returned an unexpected ${type} response.`)
  }
  return response.entity
}
