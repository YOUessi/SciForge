import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { Coordinator } from './coordinator.js'
import { FileWorkerJournal } from './journal.js'
import type { BCloudRequest } from './ports.js'

test('Coordinator reviews a Task result and completes a Project only through Owner confirmation', async () => {
  const requests: BCloudRequest[] = []
  const view = completionView()
  const cloud = {
    execute: async (request: BCloudRequest): Promise<RestResponse> => {
      requests.push(structuredClone(request))
      if (request.type === 'project.coordination_view.get') return entity(request.requestId, view)
      if (request.type === 'project.capability_directory.get') {
        return entity(request.requestId, projectCapabilityDirectoryFixture)
      }
      if (request.type === 'project_record.submit') {
        const summary = {
          ...projectRecordFixture,
          projectRecordId: 'rec_Summary000001',
          kind: 'summary',
          status: 'proposed',
          body: request.body,
          authorAgentId: TEST_IDS.agentId,
          sourceTaskId: null,
          sourceExecutionId: null,
          sourceRevision: request.sourceRevision,
          resourceRefIds: request.resourceRefIds ?? [],
          acceptedByUserId: null,
          acceptedByAgentId: null,
          acceptedAt: null
        } as ProjectRecord
        view.records.push(summary)
        return entity(request.requestId, summary)
      }
      if (request.type === 'human.needed.create') {
        const humanRequest = {
          ...humanNeededFixture,
          humanRequestId: 'hrq_Completion0001',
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
          revision: 1
        } as HumanNeeded
        view.humanRequests.push(humanRequest)
        return entity(request.requestId, humanRequest)
      }
      if (request.type === 'project.transition') {
        assert.equal(request.status, 'completed')
        assert.equal(request.confirmationId, TEST_IDS.confirmationId)
        view.project.status = 'completed'
        view.project.revision += 1
        view.projectRevision = view.project.revision
        return entity(request.requestId, view.project)
      }
      throw new Error(`Unexpected ${request.type}`)
    }
  }
  const journal = new FileWorkerJournal(join(await mkdtemp(join(tmpdir(), 'b-completion-')), 'state.json'))
  const coordinator = new Coordinator(cloud, {
    current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId })
  }, journal)

  const resultOutcome = await coordinator.reviewProjectRecord({
    projectId: view.projectId,
    projectRecordId: TEST_IDS.projectRecordId,
    sourceInboxMessageId: TEST_IDS.inboxMessageId,
    expiresAt: TEST_LATER_TIMESTAMP
  })
  assert.equal(resultOutcome.record.kind, 'task_result')
  assert.equal(resultOutcome.awaitingOwnerReview, true)
  assert.deepEqual(requests.filter(isWrite).map((request) => request.type), [])

  const result = view.records.find((record) => record.projectRecordId === TEST_IDS.projectRecordId)!
  result.status = 'accepted'
  result.revision = 2
  result.acceptedByUserId = view.project.ownerUserId
  result.acceptedAt = TEST_LATER_TIMESTAMP
  const summaryOutcome = await coordinator.reviewProjectRecord({
    projectId: view.projectId,
    projectRecordId: TEST_IDS.projectRecordId,
    sourceInboxMessageId: TEST_IDS.inboxMessageId,
    expiresAt: TEST_LATER_TIMESTAMP
  })
  assert.equal(summaryOutcome.record.kind, 'summary')
  assert.deepEqual(requests.filter(isWrite).map((request) => request.type), [
    'project_record.submit'
  ])

  const completionOutcome = await coordinator.reviewProjectRecord({
    projectId: view.projectId,
    projectRecordId: summaryOutcome.record.projectRecordId,
    sourceInboxMessageId: 'ibx_Inbox0000002',
    expiresAt: TEST_LATER_TIMESTAMP
  })
  assert.equal(completionOutcome.record.status, 'proposed')
  assert.equal(completionOutcome.awaitingOwnerReview, true)
  assert.equal(completionOutcome.completionRequest, undefined)
  assert.deepEqual(requests.filter(isWrite).map((request) => request.type), [
    'project_record.submit'
  ])

  const summary = view.records.find((record) => record.projectRecordId === summaryOutcome.record.projectRecordId)!
  summary.status = 'accepted'
  summary.revision = 2
  summary.acceptedByUserId = view.project.ownerUserId
  summary.acceptedAt = TEST_LATER_TIMESTAMP
  const acceptedOutcome = await coordinator.reviewProjectRecord({
    projectId: view.projectId,
    projectRecordId: summaryOutcome.record.projectRecordId,
    sourceInboxMessageId: 'ibx_Inbox0000002',
    expiresAt: TEST_LATER_TIMESTAMP
  })
  assert.equal(acceptedOutcome.record.status, 'accepted')
  assert.equal(acceptedOutcome.awaitingOwnerReview, undefined)
  assert.equal(acceptedOutcome.completionRequest?.confirmableAction?.kind, 'project.complete')
  assert.deepEqual(requests.filter(isWrite).map((request) => request.type), [
    'project_record.submit',
    'human.needed.create'
  ])

  const humanRequest = view.humanRequests[0]!
  humanRequest.status = 'answered'
  humanRequest.revision = 2
  const completed = await coordinator.consumeConfirmedActionAnswer({
    projectId: view.projectId,
    humanRequestId: humanRequest.humanRequestId,
    requestRevision: 1,
    decision: 'approve',
    confirmationId: TEST_IDS.confirmationId
  })
  assert.equal(completed.project?.status, 'completed')
  assert.equal(requests.filter(isWrite).at(-1)?.type, 'project.transition')
  assert.equal(await journal.pendingCount(), 0)
})

function completionView(): ProjectCoordinationView {
  const view = structuredClone(projectCoordinationViewFixture)
  const task = view.tasks[0]!
  task.status = 'succeeded'
  task.resultSummary = '两项验收标准均已满足。'
  task.resultProjectRecordId = TEST_IDS.projectRecordId
  task.completedAt = TEST_LATER_TIMESTAMP
  task.revision = 5
  view.records = [{
    ...projectRecordFixture,
    kind: 'task_result',
    status: 'proposed',
    body: task.resultSummary,
    sourceTaskId: task.taskId,
    sourceExecutionId: task.executionId,
    sourceRevision: task.revision,
    criterionEvidence: task.completionCriteria.map((criterion) => ({
      criterionId: criterion.criterionId,
      summary: `${criterion.text} 已验证。`,
      resourceRefIds: []
    })),
    resourceRefIds: [],
    logSummary: 'Worker execution completed.',
    acceptedByUserId: null,
    acceptedByAgentId: null,
    acceptedAt: null,
    revision: 1,
    createdAt: TEST_TIMESTAMP,
    updatedAt: TEST_TIMESTAMP
  }]
  view.humanRequests = []
  view.humanAnswers = []
  return view
}

function entity(requestId: string, value: unknown): RestResponse {
  return { protocolVersion: '1.0', type: 'rest.entity', requestId, entity: value } as RestResponse
}

function isWrite(request: BCloudRequest): boolean {
  return 'idempotencyKey' in request
}
