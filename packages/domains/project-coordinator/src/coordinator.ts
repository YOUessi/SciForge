import type {
  HumanNeeded,
  Project,
  ProjectCapabilityDirectory,
  ProjectCoordinationView,
  ProjectRecord,
  Task,
  WorkerRequirement
} from '@sciforge/collaboration-contracts'
import { computeTaskCreateProposalDigest } from '@sciforge/collaboration-contracts'
import {
  execute,
  expectCapabilityDirectory,
  expectCoordinationView,
  expectProject,
  expectProjectRecord,
  loadTask,
  operationKey,
  operationRequestId,
  requestId
} from './cloud.js'
import { assertCloudSafeText } from './cloud-safety.js'
import { FileWorkerJournal } from './journal.js'
import { DurableAOutbox } from './outbox.js'
import {
  allTaskResultsAccepted,
  buildProjectFinalSummary,
  computeProjectCompletionDigest,
  projectReadyForCompletion,
  validateTaskResultRecord
} from './project-completion.js'
import type { ACloudPort, BCloudRequest, CPrincipalPort } from './ports.js'

export type TaskProposal = Readonly<{
  title: string
  objective: string
  completionCriteria: readonly Readonly<{ criterionId: string; text: string }>[]
  dependencyTaskIds: readonly string[]
  requiredCapabilities: WorkerRequirement
  resourceRefIds: readonly string[]
  assigneeAgentId: string
}>

export type ConfirmedTaskProposal = TaskProposal & Readonly<{
  confirmationId: string
}>

export type ProjectPlan = Readonly<{
  projectId: string
  basedOnProjectRevision: number
  objective: string
  tasks: readonly TaskProposal[]
}>

export interface CoordinatorPlannerPort {
  plan(input: Readonly<{
    view: ProjectCoordinationView
    capabilities: ProjectCapabilityDirectory
  }>): Promise<ProjectPlan>
}

export class Coordinator {
  private readonly outbox: DurableAOutbox

  constructor(
    private readonly cloud: ACloudPort,
    private readonly principal: CPrincipalPort,
    private readonly journal: FileWorkerJournal
  ) {
    this.outbox = new DurableAOutbox(journal, cloud, (taskId) => loadTask(cloud, taskId))
  }

  async recoverPendingWrites(): Promise<number> {
    let recovered = 0
    for (const entry of await this.journal.pendingEntries()) {
      const request = entry.request as Partial<BCloudRequest>
      if (
        request.type !== 'task.create' &&
        request.type !== 'task.retry' &&
        request.type !== 'human.needed.create' &&
        request.type !== 'project_record.submit' &&
        request.type !== 'project.transition'
      ) continue
      await this.outbox.replay(entry.idempotencyKey, {})
      recovered += 1
    }
    return recovered
  }

  async context(projectId: string): Promise<Readonly<{
    view: ProjectCoordinationView
    capabilities: ProjectCapabilityDirectory
  }>> {
    const [view, capabilities] = await Promise.all([
      this.coordinationView(projectId),
      this.capabilityDirectory(projectId)
    ])
    return { view, capabilities }
  }

  async coordinationView(projectId: string): Promise<ProjectCoordinationView> {
    return expectCoordinationView(await execute(this.cloud, {
      protocolVersion: '1.0', requestId: requestId(), type: 'project.coordination_view.get', projectId
    }))
  }

  async capabilityDirectory(projectId: string): Promise<ProjectCapabilityDirectory> {
    return expectCapabilityDirectory(await execute(this.cloud, {
      protocolVersion: '1.0', requestId: requestId(), type: 'project.capability_directory.get', projectId
    }))
  }

  async requestTaskProposalConfirmation(input: Readonly<{
    projectId: string
    proposal: TaskProposal
    proposalOrdinal: number
    requestAttempt: number
    sourceInboxMessageId: string
    targetUserId: string
    prompt: string
    requiredAssurance: 'verified' | 'strong'
    expiresAt: string
  }>): Promise<HumanNeeded> {
    if (!Number.isSafeInteger(input.proposalOrdinal) || input.proposalOrdinal < 0) {
      throw new Error('Task proposal ordinal must be a non-negative integer.')
    }
    if (!Number.isSafeInteger(input.requestAttempt) || input.requestAttempt < 0) {
      throw new Error('Task proposal confirmation attempt must be a non-negative integer.')
    }
    assertCloudSafeProposal(input.proposal)
    assertCloudSafeText(input.prompt)
    const proposalDigest = computeTaskCreateProposalDigest({
      projectId: input.projectId,
      assigneeAgentId: input.proposal.assigneeAgentId,
      title: input.proposal.title,
      objective: input.proposal.objective,
      completionCriteria: input.proposal.completionCriteria,
      dependencyTaskIds: input.proposal.dependencyTaskIds,
      requiredCapabilities: input.proposal.requiredCapabilities,
      resourceRefIds: input.proposal.resourceRefIds,
      authorizationRequirements: []
    })
    const cloudKey = operationKey(
      `task-proposal-confirmation:${input.sourceInboxMessageId}:${input.proposalOrdinal}:${input.requestAttempt}:${input.targetUserId}:${proposalDigest}`
    )
    const response = await this.outbox.sendOnce(cloudKey, {}, () => ({
      protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
      type: 'human.needed.create', projectId: input.projectId, sourceKind: 'coordinator',
      sourceInboxMessageId: input.sourceInboxMessageId, targetUserId: input.targetUserId,
      requiredAssurance: input.requiredAssurance, prompt: input.prompt,
      confirmableAction: { kind: 'tasks.create', projectId: input.projectId, proposalDigest },
      expiresAt: input.expiresAt
    }))
    if (response.type !== 'rest.entity' || response.entity.type !== 'human_needed') {
      throw new Error('A returned an unexpected human.needed.create response.')
    }
    return response.entity
  }

  async plan(projectId: string, planner: CoordinatorPlannerPort): Promise<ProjectPlan> {
    const context = await this.context(projectId)
    const actor = await this.principal.current()
    if (context.view.project.coordinatorAgentId !== actor.agentId) {
      throw new Error('Current C Principal is not the Project Coordinator.')
    }
    const plan = await planner.plan(context)
    if (plan.projectId !== projectId || plan.basedOnProjectRevision !== context.view.projectRevision) {
      throw new Error('Project Plan was produced from a stale or different Project view.')
    }
    if (plan.tasks.length === 0 || plan.tasks.length > context.view.project.budget.maxTasksPerRound) {
      throw new Error('Project Plan violates the A Project task budget.')
    }
    assertCloudSafeText(plan.objective)
    for (const proposal of plan.tasks) {
      assertEligible(proposal, context.capabilities, context.view)
      for (const dependencyTaskId of proposal.dependencyTaskIds) {
        if (!context.view.tasks.some((task) => task.taskId === dependencyTaskId)) {
          throw new Error('Project Plan cites a dependency outside the A coordination view.')
        }
      }
    }
    return plan
  }

  async createTasks(
    projectId: string,
    proposals: readonly ConfirmedTaskProposal[]
  ): Promise<readonly Task[]> {
    const actor = await this.principal.current()
    const created: Task[] = []
    for (const [index, proposal] of proposals.entries()) {
      assertCloudSafeProposal(proposal)
      const { view, capabilities } = await this.context(projectId)
      if (view.project.coordinatorAgentId !== actor.agentId) {
        throw new Error('Current C Principal is not the Project Coordinator.')
      }
      assertEligible(proposal, capabilities, view)
      const cloudKey = operationKey(
        `task-create:${projectId}:${proposal.confirmationId}:${index}:${JSON.stringify(proposal)}`
      )
      const response = await this.outbox.sendOnce(cloudKey, {}, () => ({
        protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
        type: 'task.create', projectId, expectedRevision: view.projectRevision,
        assigneeAgentId: proposal.assigneeAgentId, title: proposal.title,
        objective: proposal.objective, completionCriteria: [...proposal.completionCriteria],
        dependencyTaskIds: [...proposal.dependencyTaskIds],
        requiredCapabilities: proposal.requiredCapabilities, resourceRefIds: [...proposal.resourceRefIds],
        authorizationRequirements: [], confirmationId: proposal.confirmationId
      }))
      if (response.type !== 'rest.entity' || response.entity.type !== 'task') {
        throw new Error('A returned an unexpected task.create response.')
      }
      created.push(response.entity)
    }
    return created
  }

  async retryTask(task: Task, assigneeAgentId: string, confirmationId?: string): Promise<Task> {
    const cloudKey = operationKey(
      `task-retry:${task.taskId}:${task.executionId}:${assigneeAgentId}:${confirmationId ?? 'owner-direct'}`
    )
    const response = await this.outbox.sendOnce(cloudKey, {}, async () => {
      const current = await loadTask(this.cloud, task.taskId)
      if (current.executionId !== task.executionId) throw new Error('Task retry execution fence is stale.')
      return {
        protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
        type: 'task.retry', taskId: task.taskId, executionId: task.executionId,
        assigneeAgentId, expectedRevision: current.revision,
        ...(confirmationId ? { confirmationId } : {})
      }
    })
    if (response.type !== 'rest.entity' || response.entity.type !== 'task') {
      throw new Error('A returned an unexpected task.retry response.')
    }
    return response.entity
  }

  async retryFailedTask(taskId: string, executionId: string): Promise<Task> {
    const task = await loadTask(this.cloud, taskId)
    if (task.executionId !== executionId) {
      throw new Error('Task retry execution fence is stale.')
    }
    if (task.status !== 'failed') {
      throw new Error('Only a failed Task may use the manual-recovery retry path.')
    }
    return this.retryTask(task, task.assigneeAgentId)
  }

  async requestTaskIntervention(input: Readonly<{
    operationId: string
    projectId: string
    taskId: string
    executionId: string
    action: 'retry' | 'reassign' | 'cancel'
    assigneeAgentId?: string
    expiresAt: string
  }>): Promise<HumanNeeded> {
    const actor = await this.principal.current()
    const { view, capabilities } = await this.context(input.projectId)
    assertCoordinator(view, actor.agentId)
    const task = view.tasks.find((candidate) => candidate.taskId === input.taskId)
    if (!task || task.executionId !== input.executionId) {
      throw new Error('Task intervention execution fence is stale.')
    }
    const targetAgentId = input.action === 'reassign'
      ? input.assigneeAgentId
      : task.assigneeAgentId
    if (input.action !== 'cancel') {
      if (task.status !== 'failed' && task.status !== 'rejected') {
        throw new Error('Only a failed or rejected Task may be retried or reassigned.')
      }
      if (!targetAgentId) throw new Error('Task reassignment requires a target Worker Agent.')
      assertEligible({
        title: task.title,
        objective: task.objective,
        completionCriteria: task.completionCriteria,
        dependencyTaskIds: task.dependencyTaskIds,
        requiredCapabilities: task.requiredCapabilities,
        resourceRefIds: task.resourceRefIds,
        assigneeAgentId: targetAgentId
      }, capabilities, view)
    } else if (task.status === 'succeeded' || task.status === 'cancelled') {
      throw new Error('A terminal Task cannot be cancelled.')
    }
    const action = input.action === 'cancel'
      ? {
          kind: 'task.cancel' as const,
          projectId: input.projectId,
          taskId: task.taskId,
          executionId: task.executionId
        }
      : {
          kind: 'task.retry_reassign' as const,
          projectId: input.projectId,
          taskId: task.taskId,
          fromExecutionId: task.executionId,
          assigneeAgentId: targetAgentId!
        }
    const existing = view.humanRequests.find((request) => (
      request.sourceKind === 'coordinator' &&
      request.requestedByAgentId === actor.agentId &&
      request.status === 'pending' &&
      JSON.stringify(request.confirmableAction) === JSON.stringify(action)
    ))
    if (existing) return existing
    const cloudKey = operationKey(`task-intervention:${input.operationId}:${JSON.stringify(action)}`)
    const response = await this.outbox.sendOnce(cloudKey, {}, () => ({
      protocolVersion: '1.0',
      requestId: operationRequestId(cloudKey),
      idempotencyKey: cloudKey,
      type: 'human.needed.create',
      projectId: input.projectId,
      sourceKind: 'coordinator',
      targetUserId: view.project.ownerUserId,
      requiredAssurance: 'verified',
      expiresAt: input.expiresAt,
      prompt: interventionPrompt(input.action, task, targetAgentId),
      confirmableAction: action
    }))
    if (response.type !== 'rest.entity' || response.entity.type !== 'human_needed') {
      throw new Error('A returned an unexpected Task intervention HumanNeeded response.')
    }
    return response.entity
  }

  async cancelTask(task: Task, confirmationId: string): Promise<Task> {
    const cloudKey = operationKey(
      `task-cancel:${task.taskId}:${task.executionId}:${confirmationId}`
    )
    const response = await this.outbox.sendOnce(cloudKey, {}, async () => {
      const current = await loadTask(this.cloud, task.taskId)
      if (current.executionId !== task.executionId) {
        throw new Error('Task cancellation execution fence is stale.')
      }
      return {
        protocolVersion: '1.0',
        requestId: operationRequestId(cloudKey),
        idempotencyKey: cloudKey,
        type: 'task.transition',
        taskId: current.taskId,
        executionId: current.executionId,
        expectedRevision: current.revision,
        status: 'cancelled',
        confirmationId
      }
    })
    if (response.type !== 'rest.entity' || response.entity.type !== 'task') {
      throw new Error('A returned an unexpected Task cancellation response.')
    }
    return response.entity
  }

  async reviewProjectRecord(input: Readonly<{
    projectId: string
    projectRecordId: string
    sourceInboxMessageId: string
    expiresAt: string
  }>): Promise<Readonly<{
    record: ProjectRecord
    completionRequest?: HumanNeeded
    needsPlan?: boolean
    awaitingOwnerReview?: boolean
  }>> {
    const actor = await this.principal.current()
    const view = await this.coordinationView(input.projectId)
    assertCoordinator(view, actor.agentId)
    let record = requiredProjectRecord(view, input.projectRecordId)

    if (record.kind === 'task_result') {
      const accepted = validateTaskResultRecord(view, record)
      if (record.status === 'proposed') return { record, awaitingOwnerReview: true }
      if (record.status === 'rejected') return { record, needsPlan: true }
      if (!accepted) return { record, needsPlan: true }
      if (record.status !== 'accepted' || !allTaskResultsAccepted(view)) return { record }
      if (view.project.status !== 'active') {
        throw new Error('Project finalization waits until the Project is active.')
      }
      const summaryBody = buildProjectFinalSummary(view)
      const existingSummary = view.records.find((candidate) => (
        candidate.kind === 'summary' && candidate.authorAgentId === actor.agentId &&
        candidate.body === summaryBody && candidate.status !== 'rejected' && candidate.status !== 'superseded'
      ))
      if (existingSummary) return { record: existingSummary }
      const summary = await this.submitProjectSummary(view, summaryBody, actor.agentId)
      return { record: summary }
    }

    if (record.kind !== 'summary') return { record }
    if (!allTaskResultsAccepted(view)) {
      return { record, needsPlan: true }
    }
    if (view.project.status !== 'active') {
      throw new Error('Project finalization waits until the Project is active.')
    }
    const expectedSummary = buildProjectFinalSummary(view)
    if (record.authorAgentId !== actor.agentId || record.body !== expectedSummary) {
      return { record }
    }
    if (record.status === 'proposed') return { record, awaitingOwnerReview: true }
    if (record.status !== 'accepted') return { record }
    const finalRecordDigest = computeProjectCompletionDigest(record)
    const existingRequest = view.humanRequests.find((request) => (
      request.sourceKind === 'coordinator' && request.requestedByAgentId === actor.agentId &&
      request.confirmableAction?.kind === 'project.complete' &&
      request.confirmableAction.finalRecordDigest === finalRecordDigest &&
      (request.status === 'pending' || request.status === 'answered')
    ))
    if (existingRequest) return { record, completionRequest: existingRequest }
    const priorAttempts = view.humanRequests.filter((request) => (
      request.sourceKind === 'coordinator' && request.requestedByAgentId === actor.agentId &&
      request.confirmableAction?.kind === 'project.complete' &&
      request.confirmableAction.finalRecordDigest === finalRecordDigest
    )).length
    const cloudKey = operationKey(
      `project-completion-confirmation:${input.sourceInboxMessageId}:${record.projectRecordId}:${finalRecordDigest}:${priorAttempts}`
    )
    const response = await this.outbox.sendOnce(cloudKey, {}, () => ({
      protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
      type: 'human.needed.create', projectId: input.projectId, sourceKind: 'coordinator',
      sourceInboxMessageId: input.sourceInboxMessageId, targetUserId: view.project.ownerUserId,
      requiredAssurance: 'verified', expiresAt: input.expiresAt,
      prompt: `Approve completion of Project "${view.project.displayName}" using accepted summary ${record.projectRecordId}?`,
      confirmableAction: { kind: 'project.complete', projectId: input.projectId, finalRecordDigest }
    }))
    if (response.type !== 'rest.entity' || response.entity.type !== 'human_needed') {
      throw new Error('A returned an unexpected Project completion HumanNeeded response.')
    }
    return { record, completionRequest: response.entity }
  }

  async recoverProjectFinalization(input: Readonly<{
    projectId: string
    sourceInboxMessageId: string
    expiresAt: string
  }>): Promise<Awaited<ReturnType<Coordinator['reviewProjectRecord']>> | undefined> {
    const actor = await this.principal.current()
    const view = await this.coordinationView(input.projectId)
    assertCoordinator(view, actor.agentId)
    if (view.project.status !== 'active' || !allTaskResultsAccepted(view)) return undefined

    const expectedSummary = buildProjectFinalSummary(view)
    const summary = view.records.find((record) => (
      record.kind === 'summary' &&
      record.authorAgentId === actor.agentId &&
      record.body === expectedSummary &&
      record.status !== 'rejected' &&
      record.status !== 'superseded'
    ))
    if (summary) {
      return this.reviewProjectRecord({
        ...input,
        projectRecordId: summary.projectRecordId
      })
    }

    const acceptedResult = view.tasks
      .map((task) => task.resultProjectRecordId)
      .filter((projectRecordId): projectRecordId is string => projectRecordId !== null)
      .map((projectRecordId) => view.records.find((record) => record.projectRecordId === projectRecordId))
      .find((record) => record?.kind === 'task_result' && record.status === 'accepted')
    if (!acceptedResult) return undefined
    return this.reviewProjectRecord({
      ...input,
      projectRecordId: acceptedResult.projectRecordId
    })
  }

  async consumeConfirmedActionAnswer(input: Readonly<{
    projectId: string
    humanRequestId: string
    requestRevision: number
    decision: 'approve' | 'reject' | null
    confirmationId: string | null
  }>): Promise<Readonly<{
    matched: boolean
    needsPlan?: boolean
    project?: Project
    task?: Task
  }>> {
    const actor = await this.principal.current()
    const { view } = await this.context(input.projectId)
    assertCoordinator(view, actor.agentId)
    const request = view.humanRequests.find((candidate) => candidate.humanRequestId === input.humanRequestId)
    if (!request?.confirmableAction) return { matched: false }
    const action = request.confirmableAction
    if (request.requestedByAgentId !== actor.agentId || request.status !== 'answered' ||
        request.revision !== input.requestRevision + 1) {
      throw new Error('Confirmed action answer does not match the authoritative HumanNeeded request.')
    }
    if (input.decision === 'reject') return { matched: true, needsPlan: true }
    if (input.decision !== 'approve' || !input.confirmationId) {
      throw new Error('Confirmed action requires an approved one-time confirmation.')
    }
    if (action.kind === 'task.retry_reassign') {
      const task = view.tasks.find((candidate) => candidate.taskId === action.taskId)
      if (!task || task.executionId !== action.fromExecutionId) {
        throw new Error('Task retry/reassignment confirmation targets a stale execution.')
      }
      return {
        matched: true,
        task: await this.retryTask(task, action.assigneeAgentId, input.confirmationId)
      }
    }
    if (action.kind === 'task.cancel') {
      const task = view.tasks.find((candidate) => candidate.taskId === action.taskId)
      if (!task || task.executionId !== action.executionId) {
        throw new Error('Task cancellation confirmation targets a stale execution.')
      }
      return { matched: true, task: await this.cancelTask(task, input.confirmationId) }
    }
    if (action.kind !== 'project.complete') return { matched: false }
    if (view.project.status === 'completed') return { matched: true, project: view.project }
    if (view.project.status !== 'active') {
      throw new Error('Project completion waits until the Project is active.')
    }
    if (!projectReadyForCompletion(view)) {
      throw new Error('Project completion fence failed because accepted Task results are incomplete.')
    }
    const summary = view.records.find((record) => (
      record.kind === 'summary' && record.status === 'accepted' &&
      computeProjectCompletionDigest(record) === action.finalRecordDigest
    ))
    if (!summary || summary.body !== buildProjectFinalSummary(view)) {
      throw new Error('Project completion confirmation targets a stale final summary.')
    }
    const cloudKey = operationKey(
      `project-complete:${input.projectId}:${input.confirmationId}:${action.finalRecordDigest}`
    )
    const project = expectProject(await this.outbox.sendOnce(cloudKey, {}, () => ({
      protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
      type: 'project.transition', projectId: input.projectId,
      expectedRevision: view.projectRevision, status: 'completed',
      finalRecordDigest: action.finalRecordDigest,
      confirmationId: input.confirmationId!
    })))
    return { matched: true, project }
  }

  private async submitProjectSummary(
    view: ProjectCoordinationView,
    body: string,
    agentId: string
  ): Promise<ProjectRecord> {
    assertCloudSafeText(body)
    const resultRecordIds = view.tasks.map((task) => task.resultProjectRecordId).sort().join(':')
    const cloudKey = operationKey(
      `project-final-summary:${view.projectId}:${agentId}:${resultRecordIds}:${body}`
    )
    return expectProjectRecord(await this.outbox.sendOnce(cloudKey, {}, () => ({
      protocolVersion: '1.0', requestId: operationRequestId(cloudKey), idempotencyKey: cloudKey,
      type: 'project_record.submit', projectId: view.projectId,
      sourceTaskId: null, sourceExecutionId: null, sourceRevision: view.projectRevision,
      kind: 'summary', body, resourceRefIds: []
    })))
  }
}

function interventionPrompt(
  action: 'retry' | 'reassign' | 'cancel',
  task: Task,
  assigneeAgentId: string | undefined
): string {
  if (action === 'cancel') return `Cancel Task "${task.title}" (${task.taskId})?`
  if (action === 'reassign') {
    return `Retry Task "${task.title}" on Worker Agent ${assigneeAgentId}?`
  }
  return `Retry Task "${task.title}" on its current Worker Agent ${task.assigneeAgentId}?`
}

function requiredProjectRecord(view: ProjectCoordinationView, projectRecordId: string): ProjectRecord {
  const record = view.records.find((candidate) => candidate.projectRecordId === projectRecordId)
  if (!record) throw new Error('Submitted ProjectRecord is absent from the A coordination view.')
  return record
}

function assertCoordinator(view: ProjectCoordinationView, agentId: string): void {
  if (view.project.coordinatorAgentId !== agentId) {
    throw new Error('Current C Principal is not the Project Coordinator.')
  }
}

function assertEligible(
  proposal: TaskProposal,
  directory: ProjectCapabilityDirectory,
  view: ProjectCoordinationView
): void {
  const agent = directory.agents.find((candidate) => candidate.agentId === proposal.assigneeAgentId)
  if (!agent || agent.status !== 'online') throw new Error('Proposed assignee is not online in A capability directory.')
  const member = view.members.find((candidate) => candidate.userId === agent.ownerUserId)
  if (!member?.active) throw new Error('Proposed assignee owner is not an active Project member.')
  const requirement = proposal.requiredCapabilities
  const profile = agent.profile
  if (Date.parse(profile.expiresAt) <= Date.parse(view.readAt)) {
    throw new Error('Proposed assignee capability profile is expired.')
  }
  if (requirement.osFamilies && !requirement.osFamilies.includes(profile.os.family)) {
    throw new Error(`Proposed assignee OS ${profile.os.family} is not eligible.`)
  }
  const capabilityById = new Map(profile.capabilities.map((capability) => [capability.capabilityId, capability]))
  const missing = requirement.capabilityIds.filter((id) => !capabilityById.has(id))
  if (missing.length > 0) throw new Error(`Proposed assignee lacks capabilities: ${missing.join(', ')}`)
  if (requirement.minimumEvidenceLevel) {
    const minimum = evidenceRank(requirement.minimumEvidenceLevel)
    const insufficient = requirement.capabilityIds.filter((id) => {
      const capability = capabilityById.get(id)
      return capability === undefined || evidenceRank(capability.evidence.level) < minimum
    })
    if (insufficient.length > 0) {
      throw new Error(`Proposed assignee capability evidence is insufficient: ${insufficient.join(', ')}`)
    }
  }
  if (requirement.minGpuMemoryGB !== undefined) {
    const minimumEvidence = requirement.minimumEvidenceLevel
    const eligibleGpu = profile.gpu.some((gpu) => (
      (gpu.memoryGB ?? 0) >= requirement.minGpuMemoryGB! &&
      (minimumEvidence === undefined || evidenceRank(gpu.evidence.level) >= evidenceRank(minimumEvidence))
    ))
    if (!eligibleGpu) throw new Error('Proposed assignee does not meet the GPU memory/evidence requirement.')
  }
  assertIncludesAll(profile.vpnAccessIds, requirement.vpnAccessIds, 'VPN access')
  assertIncludesAll(profile.slurmClusterIds, requirement.slurmClusterIds, 'Slurm cluster access')
  assertIncludesAll(
    profile.accessibleResourceRefIds,
    requirement.requiredResourceRefIds,
    'ResourceRef access'
  )
  if (!profile.resultReturnPolicy.evidenceRefs || !profile.resultReturnPolicy.resourceRefs) {
    throw new Error('Proposed assignee cannot return structured evidence and ResourceRefs.')
  }
  if (requirement.requireLogSummary === true && !profile.resultReturnPolicy.logSummary) {
    throw new Error('Proposed assignee cannot return the required log summary.')
  }
}

function evidenceRank(level: 'detected' | 'configured' | 'verified'): number {
  return ['detected', 'configured', 'verified'].indexOf(level)
}

function assertIncludesAll(available: readonly string[], required: readonly string[], label: string): void {
  const values = new Set(available)
  const missing = required.filter((value) => !values.has(value))
  if (missing.length > 0) throw new Error(`Proposed assignee lacks ${label}: ${missing.join(', ')}`)
}

function assertCloudSafeProposal(proposal: TaskProposal): void {
  assertCloudSafeText(proposal.title)
  assertCloudSafeText(proposal.objective)
  for (const criterion of proposal.completionCriteria) assertCloudSafeText(criterion.text)
}
