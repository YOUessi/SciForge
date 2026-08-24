import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { RestResponse, Task } from '@sciforge/collaboration-contracts'
import { FileWorkerJournal, type WorkerJournalEntry } from './journal.js'
import type { BCloudRequest } from './ports.js'
import { taskFixture } from './test-fixtures.js'
import { WorkerRunner } from './worker-runner.js'

test('Worker offer is durable and cannot start AgentRuntime before an explicit decision', async () => {
  const journal = await createJournal()
  const task = taskFixture({ status: 'offered', revision: 1 })
  let agentRuns = 0
  const runner = createRunner(journal, {
    task: () => task,
    execute: async () => { throw new Error('offer must not call A') },
    runAgent: async () => {
      agentRuns += 1
      throw new Error('offer must not run Agent')
    }
  })

  const offered = await runner.offer(task.projectId, task.taskId, task.executionId)
  assert.equal(offered.phase, 'offered')
  assert.equal(offered.projectId, task.projectId)
  assert.equal((await journal.get(task.taskId, task.executionId))?.phase, 'offered')
  await assert.rejects(
    runner.run(task.taskId, task.executionId),
    /requires an explicit accept or reject decision/u
  )
  assert.equal(agentRuns, 0)
})

test('acceptOffer sends one fenced durable accepted transition and advances locally to queued', async () => {
  const journal = await createJournal()
  let task = taskFixture({ status: 'offered', revision: 3 })
  const calls: BCloudRequest[] = []
  const runner = createRunner(journal, {
    task: () => task,
    execute: async (request) => {
      calls.push(structuredClone(request))
      assertAdmission(request, task, 'accepted')
      task = taskFixture({ status: 'accepted', revision: 4 })
      return entityResponse(request.requestId, task)
    }
  })
  await runner.offer(task.projectId, task.taskId, task.executionId)

  assert.equal((await runner.acceptOffer(task.taskId, task.executionId)).status, 'accepted')
  assert.equal((await journal.get(task.taskId, task.executionId))?.phase, 'queued')
  assert.equal((await journal.get(task.taskId, task.executionId))?.pendingCloudKey, undefined)
  assert.equal(await journal.pendingCount(), 0)

  assert.equal((await runner.acceptOffer(task.taskId, task.executionId)).status, 'accepted')
  assert.equal(calls.length, 1)
})

test('rejectOffer sends one fenced durable rejected transition and remains terminal locally', async () => {
  const journal = await createJournal()
  let task = taskFixture({ status: 'offered', revision: 7 })
  const calls: BCloudRequest[] = []
  let agentRuns = 0
  const runner = createRunner(journal, {
    task: () => task,
    execute: async (request) => {
      calls.push(structuredClone(request))
      assertAdmission(request, task, 'rejected')
      task = taskFixture({ status: 'rejected', revision: 8 })
      return entityResponse(request.requestId, task)
    },
    runAgent: async () => {
      agentRuns += 1
      throw new Error('rejected offer must not run Agent')
    }
  })
  await runner.offer(task.projectId, task.taskId, task.executionId)

  assert.equal((await runner.rejectOffer(task.taskId, task.executionId)).status, 'rejected')
  assert.equal((await journal.get(task.taskId, task.executionId))?.phase, 'rejected')
  await runner.run(task.taskId, task.executionId)
  assert.equal(agentRuns, 0)

  assert.equal((await runner.rejectOffer(task.taskId, task.executionId)).status, 'rejected')
  assert.equal(calls.length, 1)
})

test('admission recovery replays the exact accepted request without running Agent after local checkpoint failure', async () => {
  const journal = new FailQueuedCheckpointOnceJournal(
    join(await mkdtemp(join(tmpdir(), 'b-worker-admission-')), 'state.json')
  )
  let task = taskFixture({ status: 'offered', revision: 11 })
  const calls: BCloudRequest[] = []
  let agentRuns = 0
  const runner = createRunner(journal, {
    task: () => task,
    execute: async (request) => {
      calls.push(structuredClone(request))
      if (calls.length === 1) {
        assertAdmission(request, task, 'accepted')
        task = taskFixture({ status: 'accepted', revision: 12 })
      }
      return entityResponse(request.requestId, task)
    },
    runAgent: async () => {
      agentRuns += 1
      throw new Error('recovery must not run Agent')
    }
  })
  await runner.offer(task.projectId, task.taskId, task.executionId)

  await assert.rejects(
    runner.acceptOffer(task.taskId, task.executionId),
    /simulated queued checkpoint failure/u
  )
  const interrupted = await journal.get(task.taskId, task.executionId)
  assert.equal(interrupted?.phase, 'offered')
  assert.ok(interrupted?.pendingCloudKey)
  assert.equal(await journal.pendingCount(), 0)

  assert.equal(await runner.recoverPendingWrites(), 1)
  assert.equal((await journal.get(task.taskId, task.executionId))?.phase, 'queued')
  assert.equal(agentRuns, 0)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], calls[0])
})

async function createJournal(): Promise<FileWorkerJournal> {
  return new FileWorkerJournal(
    join(await mkdtemp(join(tmpdir(), 'b-worker-admission-')), 'state.json')
  )
}

function createRunner(
  journal: FileWorkerJournal,
  options: Readonly<{
    task: () => Task
    execute: (request: BCloudRequest) => Promise<RestResponse>
    runAgent?: () => Promise<never>
  }>
): WorkerRunner {
  return new WorkerRunner({
    journal,
    cloud: { execute: options.execute },
    principal: {
      current: async () => ({
        userId: options.task().assigneeUserId,
        agentId: options.task().assigneeAgentId
      })
    },
    contentSpace: {
      materialize: async () => { throw new Error('unused') },
      agentDownload: async () => { throw new Error('unused') },
      agentUploadNew: async () => { throw new Error('unused') }
    },
    agentRuntime: {
      run: options.runAgent ?? (async () => { throw new Error('unused') })
    },
    loadTask: async () => options.task(),
    now: () => new Date('2026-08-24T00:00:00.000Z')
  })
}

function assertAdmission(
  request: BCloudRequest,
  task: Task,
  status: 'accepted' | 'rejected'
): void {
  assert.equal(request.type, 'task.transition')
  if (request.type !== 'task.transition') throw new Error('Expected Task transition.')
  assert.equal(request.taskId, task.taskId)
  assert.equal(request.executionId, task.executionId)
  assert.equal(request.expectedRevision, task.revision)
  assert.equal(request.status, status)
}

function entityResponse(requestId: string, task: Task): RestResponse {
  return { protocolVersion: '1.0', requestId, type: 'rest.entity', entity: task }
}

class FailQueuedCheckpointOnceJournal extends FileWorkerJournal {
  private shouldFail = true

  override async save(entry: WorkerJournalEntry): Promise<void> {
    if (this.shouldFail && entry.phase === 'queued') {
      this.shouldFail = false
      throw new Error('simulated queued checkpoint failure')
    }
    await super.save(entry)
  }
}
