import assert from 'node:assert/strict'
import test from 'node:test'
import { projectFixture } from '@sciforge/collaboration-contracts/testing'
import { createProjectCoordinatorCapabilityFactory, type ProjectCoordinatorCapabilityOptions } from './main.js'
import {
  PROJECT_COORDINATOR_CAPABILITY_IDS,
  projectCoordinatorProjectCreateOutputSchema
} from './contract.js'
import { taskFixture } from './test-fixtures.js'

test('B exposes confirmed recovery writes through package-owned capabilities', async () => {
  const failed = taskFixture({ status: 'failed', revision: 5 })
  const retried = taskFixture({
    status: 'offered',
    revision: 6,
    executionId: 'exe_Retried000001'
  })
  const calls: string[] = []
  const definitions = createProjectCoordinatorCapabilityFactory<ProjectCoordinatorCapabilityOptions>({
    defineCapability: (definition) => definition,
    getRuntime: () => ({
      status: async () => ({
        active: true,
        connected: true,
        agentId: failed.assigneeAgentId,
        runningWorkerExecutions: 0,
        pendingWorkerExecutions: 0,
        offeredWorkerExecutions: 0,
        workerAdmissionMode: 'manual',
        pendingCoordinatorPlans: 0
      }),
      workspace: async () => { throw new Error('unused') },
      createProject: async () => { throw new Error('unused') },
      answerHumanRequest: async () => { throw new Error('unused') },
      reviewProjectRecord: async () => { throw new Error('unused') },
      resumeProject: async () => { throw new Error('unused') },
      requestTaskIntervention: async () => { throw new Error('unused') },
      decideWorkerTask: async () => { throw new Error('unused') },
      updateWorkerAdmissionMode: async () => { throw new Error('unused') },
      failManualRecovery: async (input) => {
        calls.push(`fail:${input.taskId}:${input.executionId}:${input.journalUpdatedAt}`)
        return failed
      },
      retryFailedTask: async (input) => {
        calls.push(`retry:${input.taskId}:${input.executionId}`)
        return retried
      }
    })
  }).createDefinitions()

  assert.deepEqual(definitions.map((definition) => definition.id), [
    PROJECT_COORDINATOR_CAPABILITY_IDS.statusRead,
    PROJECT_COORDINATOR_CAPABILITY_IDS.workspaceRead,
    PROJECT_COORDINATOR_CAPABILITY_IDS.projectCreate,
    PROJECT_COORDINATOR_CAPABILITY_IDS.humanAnswer,
    PROJECT_COORDINATOR_CAPABILITY_IDS.projectRecordReview,
    PROJECT_COORDINATOR_CAPABILITY_IDS.projectResume,
    PROJECT_COORDINATOR_CAPABILITY_IDS.taskInterventionRequest,
    PROJECT_COORDINATOR_CAPABILITY_IDS.workerTaskDecision,
    PROJECT_COORDINATOR_CAPABILITY_IDS.workerAdmissionModeUpdate,
    PROJECT_COORDINATOR_CAPABILITY_IDS.failManualRecovery,
    PROJECT_COORDINATOR_CAPABILITY_IDS.retryTask
  ])
  assert.equal(definitions[1]?.effect, 'read')
  assert.equal(definitions[1]?.approval, 'none')
  for (const definition of definitions.slice(2)) {
    assert.equal(definition.effect, 'external-write')
    assert.equal(definition.approval, 'confirmation')
    assert.equal(definition.concurrency.idempotency, 'required')
  }

  const context = { assertPrincipalCurrent: () => undefined }
  const failDefinition = definitions.find((definition) => (
    definition.id === PROJECT_COORDINATOR_CAPABILITY_IDS.failManualRecovery
  ))!
  assert.deepEqual(failDefinition.audiences, ['agent', 'system'])
  const failOutput = await failDefinition.handler({
    taskId: failed.taskId,
    executionId: failed.executionId,
    journalUpdatedAt: '2026-08-23T10:28:34.289Z'
  }, context)
  assert.deepEqual(failOutput.output, {
    taskId: failed.taskId,
    executionId: failed.executionId,
    status: 'failed',
    revision: failed.revision
  })

  const retryDefinition = definitions.find((definition) => (
    definition.id === PROJECT_COORDINATOR_CAPABILITY_IDS.retryTask
  ))!
  assert.deepEqual(retryDefinition.audiences, ['agent', 'system'])
  const retryOutput = await retryDefinition.handler({
    taskId: failed.taskId,
    executionId: failed.executionId
  }, context)
  assert.deepEqual(retryOutput.output, {
    taskId: retried.taskId,
    previousExecutionId: failed.executionId,
    executionId: retried.executionId,
    assigneeAgentId: retried.assigneeAgentId,
    status: 'offered',
    revision: retried.revision
  })
  assert.deepEqual(calls, [
    `fail:${failed.taskId}:${failed.executionId}:2026-08-23T10:28:34.289Z`,
    `retry:${failed.taskId}:${failed.executionId}`
  ])
})

test('Agent Runtime discovers Project creation from natural language and Host owns idempotency', async () => {
  let received: unknown
  let invocationId: string | undefined
  const definitions = createProjectCoordinatorCapabilityFactory<ProjectCoordinatorCapabilityOptions>({
    defineCapability: (definition) => definition,
    getRuntime: () => ({
      status: async () => { throw new Error('unused') },
      workspace: async () => { throw new Error('unused') },
      createProject: async (input, id) => {
        received = input
        invocationId = id
        return projectFixture
      },
      answerHumanRequest: async () => { throw new Error('unused') },
      reviewProjectRecord: async () => { throw new Error('unused') },
      resumeProject: async () => { throw new Error('unused') },
      requestTaskIntervention: async () => { throw new Error('unused') },
      decideWorkerTask: async () => { throw new Error('unused') },
      updateWorkerAdmissionMode: async () => { throw new Error('unused') },
      failManualRecovery: async () => { throw new Error('unused') },
      retryFailedTask: async () => { throw new Error('unused') }
    })
  }).createDefinitions()
  const definition = definitions.find(({ id }) => (
    id === PROJECT_COORDINATOR_CAPABILITY_IDS.projectCreate
  ))!

  assert.deepEqual(definition.audiences, ['agent'])
  assert.match(definition.title, /plan.*project/iu)
  assert.match(definition.description, /natural-language goal/iu)
  assert.equal(definition.approval, 'confirmation')
  assert.equal(definition.concurrency.idempotency, 'required')

  const output = await definition.handler({
    displayName: 'Protein structure review',
    goal: '拆分并协调一次蛋白结构复核任务。'
  }, {
    invocationId: 'agent-runtime-project-create-0001',
    assertPrincipalCurrent: () => undefined
  })

  assert.deepEqual(received, {
    displayName: 'Protein structure review',
    goal: '拆分并协调一次蛋白结构复核任务。',
    memberUserIds: [],
    budget: {
      maxTasks: 12,
      maxTasksPerRound: 4,
      maxCoordinationRounds: 4,
      maxTaskRetries: 2
    }
  })
  assert.equal(invocationId, 'agent-runtime-project-create-0001')
  assert.equal(
    projectCoordinatorProjectCreateOutputSchema.parse(output.output).project.projectId,
    projectFixture.projectId
  )
})
