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
  humanNeededFixture,
  projectCoordinationViewFixture
} from '@sciforge/collaboration-contracts/testing'
import type { CollaborationBCNodePort } from '@sciforge/domain-collaboration/bc-node-port'
import type { Coordinator } from './coordinator.js'
import { NoCoordinatorActionError, type AgentCoordinatorPlanner } from './coordinator-planner.js'
import { FileCoordinatorPlanStore } from './coordinator-plan-store.js'
import { ExecutionFenceError } from './execution-fence.js'
import type { FileWorkerJournal } from './journal.js'
import { BCRuntime } from './runtime.js'
import { taskFixture } from './test-fixtures.js'
import type { WorkerRunner } from './worker-runner.js'

test('B workspace keeps the authoritative Project visible when its capability directory is unavailable', async () => {
  const runtime = new BCRuntime({
    node: {
      register: () => () => undefined,
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: {
      entries: async () => []
    } as unknown as FileWorkerJournal,
    coordinatorPlans: {
      list: async () => []
    } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      coordinationView: async () => projectCoordinationViewFixture,
      capabilityDirectory: async () => {
        throw new Error('Capability directory is available only for an active Project.')
      }
    } as unknown as Coordinator,
    workerRunner: {} as WorkerRunner,
    plannerFor: () => { throw new Error('unused') }
  })

  const workspace = await runtime.workspace(projectCoordinationViewFixture.projectId)

  assert.equal(workspace.projects.length, 1)
  assert.equal(workspace.projects[0]?.view.projectId, projectCoordinationViewFixture.projectId)
  assert.equal(workspace.projects[0]?.capabilities, undefined)
  assert.equal(
    workspace.projects[0]?.capabilityError,
    'Capability directory is available only for an active Project.'
  )
  assert.deepEqual(workspace.unavailableProjects, [])
})

test('B workspace does not request the live capability directory for a completed Project', async () => {
  let capabilityReads = 0
  const completedView = {
    ...projectCoordinationViewFixture,
    project: {
      ...projectCoordinationViewFixture.project,
      status: 'completed' as const
    }
  }
  const runtime = new BCRuntime({
    node: {
      register: () => () => undefined,
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: { list: async () => [] } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      coordinationView: async () => completedView,
      capabilityDirectory: async () => {
        capabilityReads += 1
        throw new Error('must not be called')
      }
    } as unknown as Coordinator,
    workerRunner: {} as WorkerRunner,
    plannerFor: () => { throw new Error('unused') }
  })

  const workspace = await runtime.workspace(completedView.projectId)

  assert.equal(capabilityReads, 0)
  assert.equal(workspace.projects[0]?.view.project.status, 'completed')
  assert.equal(workspace.projects[0]?.capabilities, undefined)
  assert.equal(workspace.projects[0]?.capabilityError, undefined)
})

test('B durably records a Task offer before C may ACK it without starting AgentRuntime', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  let woke = 0
  const events: string[] = []
  let releaseQueue!: () => void
  const queueGate = new Promise<void>((resolve) => { releaseQueue = resolve })
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => {
        handler = candidate
        return () => { handler = undefined }
      },
      current: async () => ({
        userId: 'usr_123456789012', agentId: 'agt_123456789012', connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => { woke += 1 }
    },
    journal: {
      entries: async () => []
    } as unknown as FileWorkerJournal,
    coordinatorPlans: {
      get: async () => undefined,
      save: async () => { throw new Error('unused') },
      list: async () => []
    } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      recoverPendingWrites: async () => 0,
      plan: async () => { throw new Error('unused') }
    } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      offer: async () => {
        events.push('journal-offer-start')
        await queueGate
        events.push('journal-offer-committed')
        return {} as never
      },
      run: async () => { events.push('worker-started') }
    } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') }
  })

  await runtime.activate()
  assert.equal(woke, 1)
  assert.ok(handler)
  const delivery = handler(taskOffer(), new AbortController().signal)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, ['journal-offer-start'])

  releaseQueue()
  assert.deepEqual(await delivery, { status: 'completed' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(events, [
    'journal-offer-start',
    'journal-offer-committed'
  ])
  await runtime.dispose()
})

test('one local Agent acts as Coordinator or Worker from Project and Task assignments', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  const coordinatorProjects: string[] = []
  const workerExecutions: Array<readonly [string, string]> = []
  const coordinatorProjectId = TEST_IDS.projectId
  const workerProjectId = 'prj_OtherProject001'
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
    coordinatorPlans: {
      get: async () => undefined,
      list: async () => []
    } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      recoverPendingWrites: async () => 0,
      plan: async (projectId: string) => {
        coordinatorProjects.push(projectId)
        throw new NoCoordinatorActionError('No Task is required for this routing test.')
      }
    } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      offer: async (_projectId: string, taskId: string, executionId: string) => {
        workerExecutions.push([taskId, executionId])
        return {} as never
      },
      run: async () => undefined
    } as unknown as WorkerRunner,
    plannerFor: () => undefined as unknown as AgentCoordinatorPlanner
  })

  await runtime.activate()
  assert.ok(handler)
  await handler(projectStarted(coordinatorProjectId), new AbortController().signal)
  await handler(taskOffer(workerProjectId), new AbortController().signal)

  assert.deepEqual(coordinatorProjects, [coordinatorProjectId])
  assert.deepEqual(workerExecutions, [['tsk_123456789012', 'exe_123456789012']])
  await runtime.dispose()
})

test('B retries a durably queued Worker terminal write without requiring a new Inbox message', async () => {
  let attempts = 0
  let releaseSecondAttempt!: () => void
  const secondAttempt = new Promise<void>((resolve) => { releaseSecondAttempt = resolve })
  const runtime = new BCRuntime({
    node: {
      register: () => () => undefined,
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: {
      entries: async () => [{
        taskId: TEST_IDS.taskId,
        executionId: TEST_IDS.executionId,
        phase: 'terminal_queued',
        updatedAt: TEST_TIMESTAMP,
        pendingCloudKey: 'idem_worker_terminal_retry',
        terminalStatus: 'succeeded'
      }]
    } as unknown as FileWorkerJournal,
    coordinatorPlans: {
      list: async () => []
    } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      recoverPendingWrites: async () => 0
    } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      run: async () => {
        attempts += 1
        if (attempts === 1) throw new Error('Project is paused.')
        releaseSecondAttempt()
      }
    } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') },
    workerRetryDelayMs: 1
  })

  await runtime.activate()
  await secondAttempt
  assert.equal(attempts, 2)
  await runtime.dispose()
})

test('B never retries a Worker write after its execution fence becomes stale', async () => {
  let attempts = 0
  const runtime = new BCRuntime({
    node: {
      register: () => () => undefined,
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: {
      entries: async () => [{
        taskId: TEST_IDS.taskId,
        executionId: TEST_IDS.executionId,
        phase: 'terminal_queued',
        updatedAt: TEST_TIMESTAMP,
        pendingCloudKey: 'idem_stale_worker_terminal',
        terminalStatus: 'succeeded'
      }]
    } as unknown as FileWorkerJournal,
    coordinatorPlans: { list: async () => [] } as unknown as FileCoordinatorPlanStore,
    coordinator: { recoverPendingWrites: async () => 0 } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      run: async () => {
        attempts += 1
        throw new ExecutionFenceError('Task execution fence is stale.')
      }
    } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') },
    workerRetryDelayMs: 1
  })

  await runtime.activate()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(attempts, 1)
  assert.equal((await runtime.status()).runningWorkerExecutions, 0)
  await runtime.dispose()
})

test('B durably drives Project Plan through A confirmation to one idempotent Task creation', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  const directory = await mkdtemp(join(tmpdir(), 'b-runtime-plan-'))
  const plans = new FileCoordinatorPlanStore(join(directory, 'plans.json'))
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
  const createdTask = taskFixture({
    taskId: TEST_IDS.taskId,
    projectId: TEST_IDS.projectId,
    assigneeAgentId: TEST_IDS.secondAgentId
  })
  let confirmationCalls = 0
  let createCalls = 0
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => {
        handler = candidate
        return () => { handler = undefined }
      },
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
      }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: plans,
    coordinator: {
      recoverPendingWrites: async () => 0,
      plan: async () => ({
        projectId: TEST_IDS.projectId,
        basedOnProjectRevision: 1,
        objective: 'Analyze the Project inputs.',
        tasks: [proposal]
      }),
      context: async () => ({
        view: { project: { ownerUserId: TEST_IDS.userId } },
        capabilities: {}
      }),
      requestTaskProposalConfirmation: async (
        input: Parameters<Coordinator['requestTaskProposalConfirmation']>[0]
      ) => {
        confirmationCalls += 1
        assert.equal(input.sourceInboxMessageId, TEST_IDS.inboxMessageId)
        assert.equal(input.requestAttempt, 0)
        assert.equal(input.targetUserId, TEST_IDS.userId)
        assert.deepEqual(input.proposal, proposal)
        return {
          ...humanNeededFixture,
          sourceKind: 'coordinator',
          taskId: null,
          executionId: null,
          sourceInboxMessageId: TEST_IDS.inboxMessageId,
          confirmableAction: {
            kind: 'tasks.create', projectId: TEST_IDS.projectId, proposalDigest: 'a'.repeat(64)
          }
        }
      },
      createTasks: async (
        _projectId: string,
        proposals: Parameters<Coordinator['createTasks']>[1]
      ) => {
        createCalls += 1
        assert.equal(proposals[0]?.confirmationId, TEST_IDS.confirmationId)
        return [createdTask]
      }
    } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      queue: async () => undefined,
      run: async () => undefined
    } as unknown as WorkerRunner,
    plannerFor: () => undefined as unknown as AgentCoordinatorPlanner,
    now: () => new Date(TEST_TIMESTAMP)
  })

  await runtime.activate()
  assert.ok(handler)
  assert.deepEqual(await handler(projectStarted(), new AbortController().signal), { status: 'completed' })
  const awaiting = await plans.get(TEST_IDS.inboxMessageId)
  assert.equal(awaiting?.state, 'awaiting_confirmations')
  assert.equal(awaiting?.taskActions[0]?.humanRequestId, TEST_IDS.humanRequestId)
  assert.equal(awaiting?.taskActions[0]?.humanRequestRevision, humanNeededFixture.revision)
  assert.equal(awaiting?.taskActions[0]?.proposalDigest, 'a'.repeat(64))
  assert.equal(confirmationCalls, 1)

  const approved = humanAnswerReceived('approve')
  assert.deepEqual(await handler(approved, new AbortController().signal), { status: 'completed' })
  assert.equal((await plans.get(TEST_IDS.inboxMessageId))?.state, 'completed')
  assert.equal((await plans.get(TEST_IDS.inboxMessageId))?.taskActions[0]?.taskId, TEST_IDS.taskId)
  assert.equal(createCalls, 1)

  assert.deepEqual(await handler(approved, new AbortController().signal), { status: 'completed' })
  assert.equal(confirmationCalls, 1)
  assert.equal(createCalls, 1)
  assert.equal((await runtime.status()).pendingCoordinatorPlans, 0)
  await runtime.dispose()
})

test('B replaces an A-cancelled confirmation on recovery with a new durable attempt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'b-runtime-confirmation-recovery-'))
  const plans = new FileCoordinatorPlanStore(join(directory, 'plans.json'))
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
    basedOnProjectRevision: 1,
    objective: 'Analyze the Project inputs.',
    tasks: [proposal]
  }, TEST_TIMESTAMP)
  await plans.recordConfirmationRequest(TEST_IDS.inboxMessageId, 0, {
    humanRequestId: TEST_IDS.humanRequestId,
    revision: 1,
    expiresAt: TEST_LATER_TIMESTAMP,
    proposalDigest: 'a'.repeat(64)
  }, TEST_TIMESTAMP)

  const newHumanRequestId = 'hrq_Second000001'
  let requestedAttempt: number | undefined
  const runtime = new BCRuntime({
    node: {
      register: () => () => undefined,
      current: async () => ({
        userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true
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
          humanRequests: [{
            ...humanNeededFixture,
            humanRequestId: TEST_IDS.humanRequestId,
            sourceKind: 'coordinator',
            taskId: null,
            executionId: null,
            sourceInboxMessageId: TEST_IDS.inboxMessageId,
            status: 'cancelled'
          }]
        },
        capabilities: {}
      }),
      requestTaskProposalConfirmation: async (
        input: Parameters<Coordinator['requestTaskProposalConfirmation']>[0]
      ) => {
        requestedAttempt = input.requestAttempt
        return {
          ...humanNeededFixture,
          humanRequestId: newHumanRequestId,
          sourceKind: 'coordinator',
          taskId: null,
          executionId: null,
          sourceInboxMessageId: TEST_IDS.inboxMessageId,
          revision: 2,
          confirmableAction: {
            kind: 'tasks.create', projectId: TEST_IDS.projectId, proposalDigest: 'b'.repeat(64)
          }
        }
      }
    } as unknown as Coordinator,
    workerRunner: { recoverPendingWrites: async () => 0 } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') },
    now: () => new Date(TEST_TIMESTAMP)
  })

  await runtime.activate()
  const recovered = await plans.get(TEST_IDS.inboxMessageId)
  assert.equal(requestedAttempt, 1)
  assert.equal(recovered?.state, 'awaiting_confirmations')
  assert.equal(recovered?.taskActions[0]?.confirmationAttempt, 1)
  assert.equal(recovered?.taskActions[0]?.humanRequestId, newHumanRequestId)
  assert.equal(recovered?.taskActions[0]?.humanRequestRevision, 2)
  assert.equal(recovered?.taskActions[0]?.proposalDigest, 'b'.repeat(64))
  assert.equal(await plans.findByHumanRequestId(TEST_IDS.humanRequestId), undefined)
  await runtime.dispose()
})

test('B ACKs a submitted record after persisting that formal Owner review is required', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  let reviewed: Parameters<Coordinator['reviewProjectRecord']>[0] | undefined
  let planCalls = 0
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => { handler = candidate; return () => { handler = undefined } },
      current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: { list: async () => [] } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      recoverPendingWrites: async () => 0,
      reviewProjectRecord: async (input: Parameters<Coordinator['reviewProjectRecord']>[0]) => {
        reviewed = input
        return { record: {}, awaitingOwnerReview: true }
      },
      plan: async () => { planCalls += 1; throw new Error('must not plan') }
    } as unknown as Coordinator,
    workerRunner: { recoverPendingWrites: async () => 0 } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') },
    now: () => new Date(TEST_TIMESTAMP)
  })

  await runtime.activate()
  assert.ok(handler)
  assert.deepEqual(await handler(projectRecordSubmitted(), new AbortController().signal), { status: 'completed' })
  assert.equal(reviewed?.projectId, TEST_IDS.projectId)
  assert.equal(reviewed?.projectRecordId, TEST_IDS.projectRecordId)
  assert.equal(reviewed?.sourceInboxMessageId, 'ibx_Inbox0000003')
  assert.equal(planCalls, 0)
  await runtime.dispose()
})

test('B consumes a completion answer through project.transition when it is not a Task proposal answer', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  let completion: Parameters<Coordinator['consumeConfirmedActionAnswer']>[0] | undefined
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => { handler = candidate; return () => { handler = undefined } },
      current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: {
      list: async () => [],
      findByHumanRequestId: async () => undefined
    } as unknown as FileCoordinatorPlanStore,
    coordinator: {
      recoverPendingWrites: async () => 0,
      consumeConfirmedActionAnswer: async (
        input: Parameters<Coordinator['consumeConfirmedActionAnswer']>[0]
      ) => { completion = input; return { matched: true } }
    } as unknown as Coordinator,
    workerRunner: { recoverPendingWrites: async () => 0 } as unknown as WorkerRunner,
    plannerFor: () => { throw new Error('unused') }
  })

  await runtime.activate()
  assert.ok(handler)
  assert.deepEqual(await handler(humanAnswerReceived('approve'), new AbortController().signal), { status: 'completed' })
  assert.deepEqual(completion, {
    projectId: TEST_IDS.projectId,
    humanRequestId: TEST_IDS.humanRequestId,
    requestRevision: 1,
    decision: 'approve',
    confirmationId: TEST_IDS.confirmationId
  })
  await runtime.dispose()
})

test('manual Worker admission starts only the exact accepted Task execution', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  const calls: string[] = []
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => { handler = candidate; return () => { handler = undefined } },
      current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: { list: async () => [] } as unknown as FileCoordinatorPlanStore,
    coordinator: { recoverPendingWrites: async () => 0 } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      offer: async (_projectId: string, taskId: string, executionId: string) => {
        calls.push(`offer:${taskId}:${executionId}`)
        return {} as never
      },
      acceptOffer: async (taskId: string, executionId: string) => {
        calls.push(`accept:${taskId}:${executionId}`)
        return taskFixture({ taskId, executionId, status: 'accepted' })
      },
      rejectOffer: async () => { throw new Error('must not reject') },
      run: async (taskId: string, executionId: string) => {
        calls.push(`run:${taskId}:${executionId}`)
      }
    } as unknown as WorkerRunner,
    workerAdmissionSettings: {
      mode: async () => 'manual',
      setMode: async (mode) => mode
    },
    plannerFor: () => { throw new Error('unused') }
  })

  await runtime.activate()
  assert.ok(handler)
  await handler(taskOffer(), new AbortController().signal)
  assert.deepEqual(calls, ['offer:tsk_123456789012:exe_123456789012'])

  const accepted = await runtime.decideWorkerTask({
    taskId: 'tsk_123456789012',
    executionId: 'exe_123456789012',
    decision: 'accepted'
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(accepted.status, 'accepted')
  assert.deepEqual(calls, [
    'offer:tsk_123456789012:exe_123456789012',
    'accept:tsk_123456789012:exe_123456789012',
    'run:tsk_123456789012:exe_123456789012'
  ])
  await runtime.dispose()
})

test('automatic Worker admission uses the same durable accept path before AgentRuntime', async () => {
  let handler: Parameters<CollaborationBCNodePort['register']>[0] | undefined
  const calls: string[] = []
  const runtime = new BCRuntime({
    node: {
      register: (candidate) => { handler = candidate; return () => { handler = undefined } },
      current: async () => ({ userId: TEST_IDS.userId, agentId: TEST_IDS.agentId, connected: true }),
      execute: async () => { throw new Error('unused') },
      executeAsOwner: async () => { throw new Error('unused') },
      wake: () => undefined
    },
    journal: { entries: async () => [] } as unknown as FileWorkerJournal,
    coordinatorPlans: { list: async () => [] } as unknown as FileCoordinatorPlanStore,
    coordinator: { recoverPendingWrites: async () => 0 } as unknown as Coordinator,
    workerRunner: {
      recoverPendingWrites: async () => 0,
      offer: async () => { calls.push('offer'); return {} as never },
      acceptOffer: async () => {
        calls.push('accept')
        return taskFixture({ status: 'accepted' })
      },
      run: async () => { calls.push('run') }
    } as unknown as WorkerRunner,
    workerAdmissionSettings: {
      mode: async () => 'automatic',
      setMode: async (mode) => mode
    },
    plannerFor: () => { throw new Error('unused') }
  })

  await runtime.activate()
  assert.ok(handler)
  await handler(taskOffer(), new AbortController().signal)
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(calls, ['offer', 'accept', 'run'])
  await runtime.dispose()
})

function taskOffer(projectId = 'prj_123456789012'): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: 'ibx_Inbox0000001',
    recipientType: 'agent',
    recipientAgentId: 'agt_123456789012',
    sequence: 1,
    status: 'pending',
    disposition: 'active',
    createdAt: '2026-08-20T00:00:00.000Z',
    payload: {
      protocolVersion: '1.0',
      type: 'task.offered',
      projectId,
      taskId: 'tsk_123456789012',
      executionId: 'exe_123456789012',
      revision: 1
    }
  }
}

function projectStarted(projectId = TEST_IDS.projectId): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: TEST_IDS.inboxMessageId,
    recipientType: 'agent',
    recipientAgentId: TEST_IDS.agentId,
    sequence: 1,
    status: 'pending',
    disposition: 'active',
    createdAt: TEST_TIMESTAMP,
    payload: {
      protocolVersion: '1.0', type: 'project.started', projectId, revision: 1
    }
  }
}

function projectRecordSubmitted(): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: 'ibx_Inbox0000003',
    recipientType: 'agent',
    recipientAgentId: TEST_IDS.agentId,
    sequence: 3,
    status: 'pending',
    disposition: 'active',
    createdAt: TEST_LATER_TIMESTAMP,
    payload: {
      protocolVersion: '1.0',
      type: 'project_record.submitted',
      projectId: TEST_IDS.projectId,
      projectRecordId: TEST_IDS.projectRecordId,
      sourceTaskId: TEST_IDS.taskId,
      sourceExecutionId: TEST_IDS.executionId,
      revision: 1
    }
  }
}

function humanAnswerReceived(decision: 'approve' | 'reject'): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: 'ibx_Inbox0000002',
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
        answer: decision === 'approve' ? 'Approved.' : 'Rejected.',
        decision,
        confirmationId: decision === 'approve' ? TEST_IDS.confirmationId : null,
        answeredAt: TEST_LATER_TIMESTAMP,
        revision: 1,
        createdAt: TEST_TIMESTAMP,
        updatedAt: TEST_LATER_TIMESTAMP
      }
    }
  }
}
