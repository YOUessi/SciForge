import assert from 'node:assert/strict'
import test from 'node:test'
import { createProjectCoordinatorCapabilityFactory, type ProjectCoordinatorCapabilityOptions } from './main.js'
import { PROJECT_COORDINATOR_CAPABILITY_IDS } from './contract.js'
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
        pendingCoordinatorPlans: 0
      }),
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
    PROJECT_COORDINATOR_CAPABILITY_IDS.failManualRecovery,
    PROJECT_COORDINATOR_CAPABILITY_IDS.retryTask
  ])
  for (const definition of definitions.slice(1)) {
    assert.equal(definition.effect, 'external-write')
    assert.equal(definition.approval, 'confirmation')
    assert.deepEqual(definition.audiences, ['agent', 'system'])
    assert.equal(definition.concurrency.idempotency, 'required')
  }

  const context = { assertPrincipalCurrent: () => undefined }
  const failOutput = await definitions[1]!.handler({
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

  const retryOutput = await definitions[2]!.handler({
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
