import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import type {
  HumanNeeded,
  ProjectCoordinationView,
  ProjectRecord,
  RestResponse
} from '@sciforge/collaboration-contracts'
import {
  TEST_IDS,
  TEST_LATER_TIMESTAMP,
  TEST_TIMESTAMP,
  humanNeededFixture,
  projectCapabilityDirectoryFixture,
  projectCoordinationViewFixture,
  projectRecordFixture
} from '@sciforge/collaboration-contracts/testing'
import type { CollaborationBCNodePort } from '@sciforge/domain-collaboration/bc-node-port'

import { Coordinator } from './coordinator.js'
import type { AgentCoordinatorPlanner } from './coordinator-planner.js'
import { FileCoordinatorPlanStore } from './coordinator-plan-store.js'
import { FileWorkerJournal } from './journal.js'
import type { BCloudRequest } from './ports.js'
import { BCRuntime } from './runtime.js'
import type { WorkerRunner } from './worker-runner.js'

test('completed plans recover accepted results through one summary and one completion request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'b-runtime-finalization-recovery-'))
  const plans = new FileCoordinatorPlanStore(join(directory, 'plans.json'))
  await persistCompletedPlan(plans)
  const journal = new FileWorkerJournal(join(directory, 'journal.json'))
  const view = acceptedResultView()
  const writes: BCloudRequest[] = []
  let coordinationViewReads = 0

  const coordinator = new Coordinator({
    execute: async (request: BCloudRequest): Promise<RestResponse> => {
      if (request.type === 'project.coordination_view.get') {
        coordinationViewReads += 1
        return entity(request.requestId, view)
      }
      if (request.type === 'project.capability_directory.get') {
        return entity(request.requestId, projectCapabilityDirectoryFixture)
      }
      if (request.type === 'project_record.submit') {
        writes.push(structuredClone(request))
        const summary = {
          ...projectRecordFixture,
          projectRecordId: 'rec_SummaryRecovery1',
          projectId: view.projectId,
          kind: 'summary',
          status: 'proposed',
          body: request.body,
          authorUserId: TEST_IDS.userId,
          authorAgentId: TEST_IDS.agentId,
          sourceTaskId: null,
          sourceExecutionId: null,
          sourceRevision: request.sourceRevision,
          criterionEvidence: [],
          resourceRefIds: request.resourceRefIds ?? [],
          logSummary: null,
          acceptedByUserId: null,
          acceptedByAgentId: null,
          acceptedAt: null,
          revision: 1,
          createdAt: TEST_LATER_TIMESTAMP,
          updatedAt: TEST_LATER_TIMESTAMP
        } as ProjectRecord
        view.records.push(summary)
        return entity(request.requestId, summary)
      }
      if (request.type === 'human.needed.create') {
        writes.push(structuredClone(request))
        const humanRequest = {
          ...humanNeededFixture,
          humanRequestId: 'hrq_CompletionRecovery1',
          projectId: view.projectId,
          sourceKind: 'coordinator',
          taskId: null,
          executionId: null,
          sourceInboxMessageId: request.sourceInboxMessageId!,
          targetUserId: view.project.ownerUserId,
          requestedByAgentId: TEST_IDS.agentId,
          prompt: request.prompt,
          confirmableAction: request.confirmableAction ?? null,
          status: 'pending',
          expiresAt: request.expiresAt,
          answeredAt: null,
          revision: 1,
          createdAt: TEST_LATER_TIMESTAMP,
          updatedAt: TEST_LATER_TIMESTAMP
        } as HumanNeeded
        view.humanRequests.push(humanRequest)
        return entity(request.requestId, humanRequest)
      }
      throw new Error(`Unexpected ${request.type}`)
    }
  }, {
    current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId })
  }, journal)

  const runtime = new BCRuntime({
    node: nodePort(),
    journal,
    coordinatorPlans: plans,
    coordinator,
    workerRunner: { recoverPendingWrites: async () => 0 } as unknown as WorkerRunner,
    plannerFor: () => undefined as unknown as AgentCoordinatorPlanner,
    now: () => new Date(TEST_TIMESTAMP),
    coordinatorRetryDelayMs: 2
  })

  try {
    await runtime.activate()
    await waitFor(() => writes.filter((request) => request.type === 'project_record.submit').length === 1)

    const summaryWrite = writes.find((request) => request.type === 'project_record.submit')
    assert.ok(summaryWrite)
    assert.equal(summaryWrite.kind, 'summary')
    assert.equal(summaryWrite.sourceTaskId, null)
    assert.equal(summaryWrite.sourceExecutionId, null)
    assert.match(summaryWrite.body, /SciForge Project final summary/u)
    assert.equal(writes.some((request) => request.type === 'human.needed.create'), false)

    const summary = view.records.find((record) => record.kind === 'summary')!
    summary.status = 'accepted'
    summary.revision = 2
    summary.acceptedByUserId = view.project.ownerUserId
    summary.acceptedAt = TEST_LATER_TIMESTAMP
    summary.updatedAt = TEST_LATER_TIMESTAMP

    await waitFor(() => writes.filter((request) => request.type === 'human.needed.create').length === 1)
    const completionWrite = writes.find((request) => request.type === 'human.needed.create')
    assert.ok(completionWrite)
    assert.equal(completionWrite.sourceInboxMessageId, TEST_IDS.inboxMessageId)
    assert.equal(completionWrite.confirmableAction?.kind, 'project.complete')
    assert.equal(completionWrite.confirmableAction?.projectId, TEST_IDS.projectId)

    const readsAfterCompletionRequest = coordinationViewReads
    await delay(20)
    assert.ok(coordinationViewReads > readsAfterCompletionRequest, 'recovery scan must repeat during the assertion window')
    assert.deepEqual(writes.map((request) => request.type), [
      'project_record.submit',
      'human.needed.create'
    ])
  } finally {
    await runtime.dispose()
  }
})

async function persistCompletedPlan(plans: FileCoordinatorPlanStore): Promise<void> {
  const proposal = {
    title: 'Analyze samples',
    objective: 'Produce a validated analysis.',
    completionCriteria: [{ criterionId: TEST_IDS.firstCriterionId, text: 'Analysis is validated.' }],
    dependencyTaskIds: [],
    requiredCapabilities: {
      capabilityIds: [], vpnAccessIds: [], slurmClusterIds: [], requiredResourceRefIds: []
    },
    resourceRefIds: [],
    assigneeAgentId: TEST_IDS.secondAgentId
  }
  await plans.save(TEST_IDS.inboxMessageId, {
    projectId: TEST_IDS.projectId,
    basedOnProjectRevision: projectCoordinationViewFixture.projectRevision,
    objective: 'Analyze the Project inputs.',
    tasks: [proposal]
  }, TEST_TIMESTAMP)
  await plans.recordConfirmationRequest(TEST_IDS.inboxMessageId, 0, {
    humanRequestId: TEST_IDS.humanRequestId,
    revision: 1,
    expiresAt: TEST_LATER_TIMESTAMP,
    proposalDigest: 'a'.repeat(64)
  }, TEST_TIMESTAMP)
  await plans.recordAnswer(TEST_IDS.humanRequestId, {
    decision: 'approve',
    confirmationId: TEST_IDS.confirmationId
  }, TEST_TIMESTAMP)
  await plans.recordCreatedTask(TEST_IDS.inboxMessageId, 0, TEST_IDS.taskId, TEST_TIMESTAMP)
}

function acceptedResultView(): ProjectCoordinationView {
  const view = structuredClone(projectCoordinationViewFixture)
  const task = view.tasks[0]!
  task.status = 'succeeded'
  task.resultSummary = 'All acceptance criteria are satisfied.'
  task.resultProjectRecordId = TEST_IDS.projectRecordId
  task.completedAt = TEST_LATER_TIMESTAMP
  task.revision = 5
  view.records = [{
    ...projectRecordFixture,
    projectId: view.projectId,
    kind: 'task_result',
    status: 'accepted',
    body: task.resultSummary,
    sourceTaskId: task.taskId,
    sourceExecutionId: task.executionId,
    sourceRevision: task.revision,
    criterionEvidence: task.completionCriteria.map((criterion) => ({
      criterionId: criterion.criterionId,
      summary: `${criterion.text} verified.`,
      resourceRefIds: []
    })),
    resourceRefIds: [],
    logSummary: 'Worker execution completed.',
    acceptedByUserId: view.project.ownerUserId,
    acceptedByAgentId: null,
    acceptedAt: TEST_LATER_TIMESTAMP,
    revision: 2,
    createdAt: TEST_TIMESTAMP,
    updatedAt: TEST_LATER_TIMESTAMP
  }]
  view.humanRequests = []
  view.humanAnswers = []
  return view
}

function nodePort(): CollaborationBCNodePort {
  return {
    register: () => () => undefined,
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async () => { throw new Error('unused') },
    executeAsOwner: async () => { throw new Error('unused') },
    wake: () => undefined
  }
}

function entity(requestId: string, value: unknown): RestResponse {
  return { protocolVersion: '1.0', type: 'rest.entity', requestId, entity: value } as RestResponse
}

async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for recovery scan.')
    await delay(2)
  }
}
