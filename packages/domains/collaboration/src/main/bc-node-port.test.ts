import assert from 'node:assert/strict'
import test from 'node:test'

import type { RestRequest, RestResponse } from '@sciforge/collaboration-contracts'
import {
  TEST_IDS,
  TEST_HASH,
  agentInboxMessageFixture,
  humanAnswerFixture,
  projectFixture,
  projectRecordFixture,
  taskFixture
} from '@sciforge/collaboration-contracts/testing'

import {
  BCInboxRetryError,
  CollaborationBCNodePortImpl,
  type CollaborationBCOwnerCloudRequest
} from './bc-node-port.js'

test('B/C port durably retries while B is unavailable and allows only one handler', async () => {
  const capabilityChanges: boolean[] = []
  const port = createPort((enabled) => capabilityChanges.push(enabled))

  await assert.rejects(
    port.handle(agentInboxMessageFixture, new AbortController().signal),
    (error: unknown) => error instanceof BCInboxRetryError && error.safeCode === 'bc_unavailable'
  )
  const unregister = port.register(async () => ({ status: 'completed' }))
  assert.throws(() => port.register(async () => ({ status: 'completed' })), /already registered/u)
  await port.handle(agentInboxMessageFixture, new AbortController().signal)
  unregister()
  unregister()

  assert.deepEqual(capabilityChanges, [true, false])
})

test('B/C port preserves retry outcomes and freezes C-owned values', async () => {
  const port = createPort()
  const unregister = port.register(async () => ({ status: 'retry', safeCode: 'worker_busy' }))

  await assert.rejects(
    port.handle(agentInboxMessageFixture, new AbortController().signal),
    (error: unknown) => error instanceof BCInboxRetryError && error.safeCode === 'worker_busy'
  )
  unregister()

  const principal = await port.current()
  const response = await port.execute({
    protocolVersion: '1.0', requestId: TEST_IDS.requestId,
    type: 'task.get', taskId: TEST_IDS.taskId
  })
  assert.equal(Object.isFrozen(principal), true)
  assert.equal(Object.isFrozen(response), true)
})

test('B/C port rejects valid A commands outside the exact B allowlist at runtime', async () => {
  let executions = 0
  const port = new CollaborationBCNodePortImpl({
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async () => {
      executions += 1
      throw new Error('must not execute')
    },
    executeAsOwner: async () => { throw new Error('unused') },
    wake: () => undefined,
    projectRuntimeChanged: () => undefined
  })

  await assert.rejects(port.execute({
    protocolVersion: '1.0', requestId: TEST_IDS.requestId,
    type: 'project.get', projectId: TEST_IDS.projectId
  } as never), /unauthorized B cloud command/u)
  assert.equal(executions, 0)
})

test('B/C port admits only the formal A commands required for Project finalization', async () => {
  const executed: RestRequest[] = []
  const port = new CollaborationBCNodePortImpl({
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async (request) => {
      executed.push(structuredClone(request))
      return {
        protocolVersion: '1.0', requestId: request.requestId,
        type: 'rest.entity', entity: taskFixture
      }
    },
    executeAsOwner: async () => { throw new Error('unused') },
    wake: () => undefined,
    projectRuntimeChanged: () => undefined
  })

  await port.execute({
    protocolVersion: '1.0', requestId: TEST_IDS.requestId,
    type: 'project_record.submit', idempotencyKey: 'idem_summary_submit_01',
    projectId: TEST_IDS.projectId, sourceTaskId: null, sourceExecutionId: null,
    sourceRevision: 1, kind: 'summary', body: 'All accepted Task results satisfy the Project goal.',
    resourceRefIds: []
  })
  await port.execute({
    protocolVersion: '1.0', requestId: TEST_IDS.requestId,
    type: 'project.transition', idempotencyKey: 'idem_project_complete_01',
    projectId: TEST_IDS.projectId, expectedRevision: 1, status: 'completed',
    finalRecordDigest: TEST_HASH, confirmationId: TEST_IDS.confirmationId
  })

  assert.deepEqual(executed.map((request) => request.type), [
    'project_record.submit',
    'project.transition'
  ])
})

test('B/C Owner port forwards exactly the four Owner interactions and freezes responses', async () => {
  const forwarded: CollaborationBCOwnerCloudRequest[] = []
  const port = new CollaborationBCNodePortImpl({
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async () => { throw new Error('unused') },
    executeAsOwner: async (request) => {
      forwarded.push(request)
      return ownerResponse(request)
    },
    wake: () => undefined,
    projectRuntimeChanged: () => undefined
  })
  const requests: CollaborationBCOwnerCloudRequest[] = [
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'project.create', idempotencyKey: 'idem_owner_project_create_01',
      ownerUserId: TEST_IDS.userId, displayName: 'Owner Project',
      goal: 'Exercise the exact B to C Owner command boundary.',
      memberUserIds: [TEST_IDS.userId, TEST_IDS.secondUserId],
      coordinatorAgentId: TEST_IDS.agentId,
      budget: { maxTasks: 5, maxTasksPerRound: 2, maxCoordinationRounds: 3, maxTaskRetries: 1 }
    },
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'human.answer', idempotencyKey: 'idem_owner_human_answer_01',
      humanRequestId: TEST_IDS.humanRequestId, requestRevision: 1,
      answer: 'Approve the frozen proposal.', decision: 'approve'
    },
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'project_record.accept', idempotencyKey: 'idem_owner_record_accept_01',
      projectRecordId: TEST_IDS.projectRecordId, expectedRevision: 1, decision: 'accepted'
    },
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'project.transition', idempotencyKey: 'idem_owner_project_resume_01',
      projectId: TEST_IDS.projectId, expectedRevision: 1, status: 'active'
    }
  ]

  const responses: RestResponse[] = []
  for (const request of requests) responses.push(await port.executeAsOwner(request))

  assert.deepEqual(forwarded, requests)
  assert.deepEqual(forwarded.map((request) => request.type), [
    'project.create',
    'human.answer',
    'project_record.accept',
    'project.transition'
  ])
  for (let index = 0; index < requests.length; index += 1) {
    const response = responses[index]
    assert.notEqual(forwarded[index], requests[index])
    assert.equal(Object.isFrozen(response), true)
    if (response?.type === 'rest.entity') {
      assert.equal(Object.isFrozen(response.entity), true)
    }
  }
  assert.notEqual(
    (forwarded[0] as Extract<RestRequest, { type: 'project.create' }>).memberUserIds,
    (requests[0] as Extract<RestRequest, { type: 'project.create' }>).memberUserIds
  )
})

test('B/C Owner port rejects other valid A commands before reaching Owner transport', async () => {
  let executions = 0
  const port = new CollaborationBCNodePortImpl({
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async () => { throw new Error('unused') },
    executeAsOwner: async () => {
      executions += 1
      throw new Error('must not execute')
    },
    wake: () => undefined,
    projectRuntimeChanged: () => undefined
  })
  const unauthorized: RestRequest[] = [
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'task.get', taskId: TEST_IDS.taskId
    },
    {
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'project_record.submit', idempotencyKey: 'idem_owner_record_submit_01',
      projectId: TEST_IDS.projectId, sourceTaskId: null, sourceExecutionId: null,
      sourceRevision: 1, kind: 'summary', body: 'Owner port must not submit records.',
      resourceRefIds: []
    }
  ]

  for (const request of unauthorized) {
    await assert.rejects(
      port.executeAsOwner(request as never),
      new RegExp(`unauthorized B Owner command: ${request.type}`, 'u')
    )
  }
  assert.equal(executions, 0)
})

function ownerResponse(request: CollaborationBCOwnerCloudRequest): RestResponse {
  const entity = request.type === 'human.answer'
    ? humanAnswerFixture
    : request.type === 'project_record.accept'
      ? projectRecordFixture
      : projectFixture
  return {
    protocolVersion: '1.0',
    requestId: request.requestId,
    type: 'rest.entity',
    entity
  }
}

function createPort(projectRuntimeChanged: (available: boolean) => void = () => undefined) {
  return new CollaborationBCNodePortImpl({
    current: async () => ({
      userId: TEST_IDS.userId,
      agentId: TEST_IDS.agentId,
      connected: true
    }),
    execute: async (_request: Extract<RestRequest, { type: 'task.get' }>) => ({
      protocolVersion: '1.0', requestId: TEST_IDS.requestId,
      type: 'rest.entity', entity: taskFixture
    }),
    executeAsOwner: async () => { throw new Error('unused') },
    wake: () => undefined,
    projectRuntimeChanged
  })
}
