import { createHash } from 'node:crypto'
import type {
  ProjectCoordinationView,
  ProjectRecord,
  Task
} from '@sciforge/collaboration-contracts'

const FINAL_SUMMARY_LIMIT = 20_000
const FINAL_SUMMARY_PREFIX = 'SciForge Project final summary'
const COMPLETION_DIGEST_DOMAIN = 'SCIFORGE-PROJECT-COMPLETION-V1'
const TRUNCATION_MARKER = '\n[summary truncated deterministically]'

export function validateTaskResultRecord(
  view: ProjectCoordinationView,
  record: ProjectRecord
): boolean {
  if (record.kind !== 'task_result' || !record.sourceTaskId || !record.sourceExecutionId) return false
  const task = view.tasks.find((candidate) => candidate.taskId === record.sourceTaskId)
  if (!task || task.status !== 'succeeded') return false
  if (task.executionId !== record.sourceExecutionId) return false
  if (task.resultProjectRecordId !== record.projectRecordId) return false
  if (task.resultSummary !== record.body) return false
  const expectedCriteria = new Set(task.completionCriteria.map((criterion) => criterion.criterionId))
  const actualCriteria = new Set(record.criterionEvidence.map((evidence) => evidence.criterionId))
  return expectedCriteria.size === actualCriteria.size &&
    [...expectedCriteria].every((criterionId) => actualCriteria.has(criterionId))
}

export function acceptedTaskResult(
  view: ProjectCoordinationView,
  task: Task
): ProjectRecord | undefined {
  if (task.status !== 'succeeded' || !task.resultProjectRecordId) return undefined
  const record = view.records.find((candidate) => candidate.projectRecordId === task.resultProjectRecordId)
  return record?.status === 'accepted' && validateTaskResultRecord(view, record) ? record : undefined
}

export function projectReadyForCompletion(view: ProjectCoordinationView): boolean {
  return view.project.status === 'active' && allTaskResultsAccepted(view)
}

export function allTaskResultsAccepted(view: ProjectCoordinationView): boolean {
  return view.tasks.length > 0 &&
    view.tasks.every((task) => acceptedTaskResult(view, task) !== undefined)
}

export function buildProjectFinalSummary(view: ProjectCoordinationView): string {
  if (!projectReadyForCompletion(view)) {
    throw new Error('Project cannot be summarized until every Task has an accepted result.')
  }
  const lines = [
    FINAL_SUMMARY_PREFIX,
    `Project: ${view.project.displayName}`,
    `Goal: ${view.project.goal}`,
    'Accepted Task results:'
  ]
  for (const task of [...view.tasks].sort((left, right) => left.taskId.localeCompare(right.taskId))) {
    const result = acceptedTaskResult(view, task)!
    lines.push(`- ${task.title} [${task.taskId}/${task.executionId}]: ${result.body}`)
  }
  const summary = lines.join('\n')
  if (summary.length <= FINAL_SUMMARY_LIMIT) return summary
  return `${summary.slice(0, FINAL_SUMMARY_LIMIT - TRUNCATION_MARKER.length)}${TRUNCATION_MARKER}`
}

export function computeProjectCompletionDigest(record: ProjectRecord): string {
  if (record.kind !== 'summary' || record.status !== 'accepted') {
    throw new Error('Project completion digest requires an accepted summary record.')
  }
  return createHash('sha256').update([
    COMPLETION_DIGEST_DOMAIN,
    record.projectId,
    record.projectRecordId,
    record.body
  ].join('\n'), 'utf8').digest('hex')
}
