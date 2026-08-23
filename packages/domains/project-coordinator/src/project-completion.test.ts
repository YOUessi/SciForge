import assert from 'node:assert/strict'
import test from 'node:test'
import type { ProjectCoordinationView, ProjectRecord } from '@sciforge/collaboration-contracts'
import {
  TEST_IDS,
  TEST_LATER_TIMESTAMP,
  projectCoordinationViewFixture,
  projectRecordFixture
} from '@sciforge/collaboration-contracts/testing'
import {
  buildProjectFinalSummary,
  computeProjectCompletionDigest,
  projectReadyForCompletion,
  validateTaskResultRecord
} from './project-completion.js'

test('B validates accepted structured results and derives a deterministic completion digest', () => {
  const view = completionView()
  const record = view.records[0]!

  assert.equal(validateTaskResultRecord(view, record), true)
  assert.equal(projectReadyForCompletion(view), true)
  assert.equal(buildProjectFinalSummary(view), [
    'SciForge Project final summary',
    'Project: 联合研究项目',
    'Goal: 完成样本分析并形成可审查结论。',
    'Accepted Task results:',
    `- 分析样本 [${TEST_IDS.taskId}/${TEST_IDS.executionId}]: 两项验收标准均已满足。`
  ].join('\n'))

  const summaryRecord = {
    ...projectRecordFixture,
    projectRecordId: 'rec_Summary000001',
    kind: 'summary',
    status: 'accepted',
    body: buildProjectFinalSummary(view),
    sourceTaskId: null,
    sourceExecutionId: null,
    criterionEvidence: [],
    resourceRefIds: [],
    logSummary: null,
    acceptedByUserId: null,
    acceptedByAgentId: TEST_IDS.agentId,
    acceptedAt: TEST_LATER_TIMESTAMP,
    revision: 2
  } as ProjectRecord
  assert.equal(
    computeProjectCompletionDigest(summaryRecord),
    'e05e7ea30242a9897749c584535359c823647392cc2c5e6c4fa8001100c235b7'
  )
})

test('B refuses completion when evidence does not cover the exact Task criteria', () => {
  const view = completionView()
  view.records[0]!.criterionEvidence.pop()

  assert.equal(validateTaskResultRecord(view, view.records[0]!), false)
  assert.equal(projectReadyForCompletion(view), false)
  assert.throws(() => buildProjectFinalSummary(view), /accepted result/u)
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
    status: 'accepted',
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
    acceptedByAgentId: TEST_IDS.agentId,
    acceptedAt: TEST_LATER_TIMESTAMP,
    revision: 2
  }]
  view.humanRequests = []
  view.humanAnswers = []
  return view
}
