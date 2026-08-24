import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { AgentInboxMessage } from '@sciforge/collaboration-contracts'
import {
  TEST_IDS,
  TEST_LATER_TIMESTAMP,
  TEST_TIMESTAMP,
  humanNeededFixture
} from '@sciforge/collaboration-contracts/testing'
import type { CollaborationBCNodePort } from '@sciforge/domain-collaboration/bc-node-port'
import type { Coordinator, ProjectPlan } from './coordinator.js'
import type { AgentCoordinatorPlanner } from './coordinator-planner.js'
import { FileCoordinatorPlanStore } from './coordinator-plan-store.js'
import type { FileWorkerJournal } from './journal.js'
import { BCRuntime } from './runtime.js'
import type { WorkerRunner } from './worker-runner.js'

test('B persists a rejected Task proposal and replans from the answer Inbox without creating the old Task', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'b-runtime-rejected-replan-'))
  const plans = new FileCoordinatorPlanStore(join(directory, 'plans.json'))
  const oldProposal = taskProposal('Old analysis', TEST_IDS.secondAgentId)
  await plans.save(TEST_IDS.inboxMessageId, projectPlan('Old plan', oldProposal), TEST_TIMESTAMP)
  await plans.recordConfirmationRequest(TEST_IDS.inboxMessageId, 0, {
    humanRequestId: TEST_IDS.humanRequestId,
    revision: 1,
    expiresAt: TEST_LATER_TIMESTAMP,
    proposalDigest: 'a'.repeat(64)
  }, TEST_TIMESTAMP)

  const answerMessage = rejectedAnswerMessage()
  const newHumanRequestId = 'hrq_Replanned00001'
  const newProposal = taskProposal('Replanned analysis', TEST_IDS.agentId)
  const planner = {} as AgentCoordinatorPlanner
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  let plannerSource: AgentInboxMessage | undefined
  let plannedWith: AgentCoordinatorPlanner | undefined
  let createCalls = 0
  let requestSource: string | undefined

  const runtime = new BCRuntime({
    node: {
      register: (candidate) => {
        handler = candidate
        return () => { handler = undefined }
      },
      current: async () => ({
        userId: TEST_IDS.userId,
        agentId: TEST_IDS.agentId,
        connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: plans,
    coordinator: {
      recoverPendingWrites: async () => 0,
      context: async () => ({
        view: {
          project: { ownerUserId: TEST_IDS.userId },
          humanRequests: []
        },
        capabilities: {}
      }),
      plan: async (_projectId: string, selectedPlanner: AgentCoordinatorPlanner) => {
        plannedWith = selectedPlanner
        return projectPlan('Plan revised after Owner rejection', newProposal)
      },
      requestTaskProposalConfirmation: async (
        input: Parameters<Coordinator['requestTaskProposalConfirmation']>[0]
      ) => {
        requestSource = input.sourceInboxMessageId
        return {
          ...humanNeededFixture,
          humanRequestId: newHumanRequestId,
          sourceKind: 'coordinator',
          taskId: null,
          executionId: null,
          sourceInboxMessageId: answerMessage.inboxMessageId,
          confirmableAction: {
            kind: 'tasks.create',
            projectId: TEST_IDS.projectId,
            proposalDigest: 'b'.repeat(64)
          }
        }
      },
      createTasks: async () => {
        createCalls += 1
        throw new Error('A rejected proposal must never be created.')
      }
    } as unknown as Coordinator,
    workerRunner: { recoverPendingWrites: async () => 0 } as unknown as WorkerRunner,
    plannerFor: (message) => {
      plannerSource = message
      return planner
    },
    now: () => new Date(TEST_LATER_TIMESTAMP)
  })

  await runtime.activate()
  assert.ok(handler)

  assert.deepEqual(await handler(answerMessage, new AbortController().signal), { status: 'completed' })

  const rejectedPlan = await plans.get(TEST_IDS.inboxMessageId)
  assert.equal(rejectedPlan?.state, 'completed')
  assert.equal(rejectedPlan?.taskActions[0]?.state, 'rejected')
  assert.equal(rejectedPlan?.taskActions[0]?.taskId, undefined)

  assert.equal(plannerSource?.inboxMessageId, answerMessage.inboxMessageId)
  assert.equal(plannedWith, planner)
  assert.equal(requestSource, answerMessage.inboxMessageId)
  const replacementPlan = await plans.get(answerMessage.inboxMessageId)
  assert.equal(replacementPlan?.plan.objective, 'Plan revised after Owner rejection')
  assert.equal(replacementPlan?.plan.tasks[0]?.title, 'Replanned analysis')
  assert.equal(replacementPlan?.state, 'awaiting_confirmations')
  assert.equal(replacementPlan?.taskActions[0]?.state, 'awaiting_confirmation')
  assert.equal(replacementPlan?.taskActions[0]?.humanRequestId, newHumanRequestId)
  assert.equal(createCalls, 0)

  await runtime.dispose()
})

function taskProposal(title: string, assigneeAgentId: string): ProjectPlan['tasks'][number] {
  return {
    title,
    objective: `${title} objective.`,
    completionCriteria: [{
      criterionId: TEST_IDS.firstCriterionId,
      text: `${title} is validated.`
    }],
    dependencyTaskIds: [],
    requiredCapabilities: {
      capabilityIds: [],
      vpnAccessIds: [],
      slurmClusterIds: [],
      requiredResourceRefIds: []
    },
    resourceRefIds: [],
    assigneeAgentId
  }
}

function projectPlan(objective: string, proposal: ProjectPlan['tasks'][number]): ProjectPlan {
  return {
    projectId: TEST_IDS.projectId,
    basedOnProjectRevision: 1,
    objective,
    tasks: [proposal]
  }
}

function rejectedAnswerMessage(): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: 'ibx_ReplanAnswer01',
    recipientType: 'agent',
    recipientAgentId: TEST_IDS.agentId,
    sequence: 2,
    status: 'pending',
    disposition: 'active',
    createdAt: TEST_LATER_TIMESTAMP,
    payload: {
      protocolVersion: '1.0',
      type: 'human.answer.received',
      answer: {
        schemaVersion: 1,
        type: 'human_answer',
        humanAnswerId: TEST_IDS.humanAnswerId,
        humanRequestId: TEST_IDS.humanRequestId,
        projectId: TEST_IDS.projectId,
        taskId: null,
        executionId: null,
        requestRevision: 1,
        answeredByUserId: TEST_IDS.userId,
        answeredFromHumanEndpointId: TEST_IDS.humanEndpointId,
        assurance: 'verified',
        answer: 'Reject this proposal and revise the plan.',
        decision: 'reject',
        confirmationId: null,
        answeredAt: TEST_LATER_TIMESTAMP,
        revision: 1,
        createdAt: TEST_TIMESTAMP,
        updatedAt: TEST_LATER_TIMESTAMP
      }
    }
  }
}
