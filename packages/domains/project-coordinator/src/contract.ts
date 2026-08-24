import { z } from 'zod'
import {
  agentIdSchema,
  executionIdSchema,
  humanAnswerSchema,
  humanNeededSchema,
  humanRequestIdSchema,
  inboxMessageIdSchema,
  projectBudgetSchema,
  projectCapabilityDirectorySchema,
  projectCoordinationViewSchema,
  projectIdSchema,
  projectRecordIdSchema,
  projectRecordSchema,
  projectSchema,
  revisionSchema,
  resourceRefIdSchema,
  taskCriterionSchema,
  taskIdSchema,
  taskSchema,
  timestampSchema,
  userIdSchema,
  workerRequirementSchema
} from '@sciforge/collaboration-contracts'

export const PROJECT_COORDINATOR_CAPABILITY_IDS = Object.freeze({
  statusRead: 'project.coordinator.status.read',
  workspaceRead: 'project.coordinator.workspace.read',
  projectCreate: 'project.coordinator.project.create',
  humanAnswer: 'project.coordinator.human.answer',
  projectRecordReview: 'project.coordinator.project-record.review',
  projectResume: 'project.coordinator.project.resume',
  taskInterventionRequest: 'project.coordinator.task.intervention.request',
  workerTaskDecision: 'project.worker.task.decision',
  workerAdmissionModeUpdate: 'project.worker.admission-mode.update',
  failManualRecovery: 'project.worker.manual-recovery.fail',
  retryTask: 'project.coordinator.task.retry'
})

export const projectCoordinatorStatusReadInputSchema = z.object({}).strict()
export const projectCoordinatorStatusSchema = z.object({
  active: z.boolean(),
  connected: z.boolean(),
  userId: userIdSchema.optional(),
  agentId: agentIdSchema.optional(),
  runningWorkerExecutions: z.number().int().nonnegative(),
  pendingWorkerExecutions: z.number().int().nonnegative(),
  offeredWorkerExecutions: z.number().int().nonnegative(),
  workerAdmissionMode: z.enum(['manual', 'automatic']),
  pendingCoordinatorPlans: z.number().int().nonnegative()
}).strict()

const taskProposalViewSchema = z.object({
  title: z.string().trim().min(1).max(200),
  objective: z.string().trim().min(1).max(32_000),
  completionCriteria: z.array(taskCriterionSchema).min(1).max(100),
  dependencyTaskIds: z.array(taskIdSchema).max(1_000),
  requiredCapabilities: workerRequirementSchema,
  resourceRefIds: z.array(resourceRefIdSchema).max(1_000),
  assigneeAgentId: agentIdSchema,
  recommendationReason: z.string().trim().min(1).max(4_000)
}).strict()

const planActionViewSchema = z.object({
  taskIndex: z.number().int().nonnegative(),
  state: z.enum(['awaiting_request', 'awaiting_confirmation', 'approved', 'rejected', 'created']),
  humanRequestId: humanRequestIdSchema.optional(),
  humanRequestExpiresAt: timestampSchema.optional(),
  taskId: taskIdSchema.optional()
}).strict()

export const projectWorkerTaskViewSchema = z.object({
  projectId: projectIdSchema.optional(),
  taskId: taskIdSchema,
  executionId: executionIdSchema,
  phase: z.enum([
    'offered',
    'queued',
    'inputs_ready',
    'agent_started',
    'agent_completed',
    'output_uploading',
    'resource_registering',
    'outputs_uploaded',
    'terminal_queued',
    'succeeded',
    'failed',
    'rejected',
    'manual_recovery'
  ]),
  updatedAt: timestampSchema,
  task: taskSchema.optional(),
  currentExecution: z.boolean(),
  recoveryReason: z.string().trim().min(1).max(2_000).optional()
}).strict()

export const projectCoordinatorPlanViewSchema = z.object({
  sourceInboxMessageId: inboxMessageIdSchema,
  state: z.enum(['requesting_confirmations', 'awaiting_confirmations', 'creating_tasks', 'completed']),
  projectId: projectIdSchema,
  basedOnProjectRevision: revisionSchema,
  objective: z.string().trim().min(1).max(32_000),
  tasks: z.array(taskProposalViewSchema).min(1).max(1_000),
  actions: z.array(planActionViewSchema).min(1).max(1_000),
  savedAt: timestampSchema,
  updatedAt: timestampSchema
}).strict()

export const projectCoordinatorResultSuggestionSchema = z.object({
  projectRecordId: projectRecordIdSchema,
  taskId: taskIdSchema,
  recommendation: z.enum(['accept', 'redo']),
  reason: z.string().trim().min(1).max(4_000)
}).strict()

export const projectCoordinatorWorkspaceProjectSchema = z.object({
  view: projectCoordinationViewSchema,
  capabilities: projectCapabilityDirectorySchema.optional(),
  capabilityError: z.string().trim().min(1).max(2_000).optional(),
  plans: z.array(projectCoordinatorPlanViewSchema).max(10_000),
  resultSuggestions: z.array(projectCoordinatorResultSuggestionSchema).max(10_000)
}).strict()

export const projectCoordinatorWorkspaceReadInputSchema = z.object({
  projectId: projectIdSchema.optional()
}).strict()

export const projectCoordinatorWorkspaceSchema = z.object({
  runtime: projectCoordinatorStatusSchema,
  workerTasks: z.array(projectWorkerTaskViewSchema).max(10_000),
  projects: z.array(projectCoordinatorWorkspaceProjectSchema).max(1_000),
  unavailableProjects: z.array(z.object({
    projectId: projectIdSchema,
    message: z.string().trim().min(1).max(2_000)
  }).strict()).max(1_000)
}).strict()

export const projectCoordinatorProjectCreateInputSchema = z.object({
  displayName: z.string().trim().min(1).max(200),
  goal: z.string().trim().min(1).max(32_000),
  memberUserIds: z.array(userIdSchema).max(1_000).default([]),
  budget: projectBudgetSchema.default({
    maxTasks: 12,
    maxTasksPerRound: 4,
    maxCoordinationRounds: 4,
    maxTaskRetries: 2
  })
}).strict()

export const projectCoordinatorProjectCreateOutputSchema = z.object({
  project: projectSchema
}).strict()

export const projectCoordinatorHumanAnswerInputSchema = z.object({
  humanRequestId: humanRequestIdSchema,
  requestRevision: revisionSchema,
  answer: z.string().trim().min(1).max(32_000),
  decision: z.enum(['approve', 'reject'])
}).strict()

export const projectCoordinatorHumanAnswerOutputSchema = z.object({
  answer: humanAnswerSchema
}).strict()

export const projectCoordinatorRecordReviewInputSchema = z.object({
  projectRecordId: projectRecordIdSchema,
  expectedRevision: revisionSchema,
  decision: z.enum(['accepted', 'rejected'])
}).strict()

export const projectCoordinatorRecordReviewOutputSchema = z.object({
  record: projectRecordSchema
}).strict()

export const projectCoordinatorProjectResumeInputSchema = z.object({
  projectId: projectIdSchema,
  expectedRevision: revisionSchema
}).strict()

export const projectCoordinatorProjectResumeOutputSchema = z.object({
  project: projectSchema
}).strict()

export const projectCoordinatorTaskInterventionInputSchema = z.object({
  projectId: projectIdSchema,
  taskId: taskIdSchema,
  executionId: executionIdSchema,
  action: z.enum(['retry', 'reassign', 'cancel']),
  assigneeAgentId: agentIdSchema.optional()
}).strict().superRefine((input, context) => {
  if (input.action === 'reassign' && !input.assigneeAgentId) {
    context.addIssue({
      code: 'custom',
      path: ['assigneeAgentId'],
      message: 'Reassignment requires a target Worker Agent.'
    })
  }
  if (input.action !== 'reassign' && input.assigneeAgentId) {
    context.addIssue({
      code: 'custom',
      path: ['assigneeAgentId'],
      message: 'Only reassignment may select a different Worker Agent.'
    })
  }
})

export const projectCoordinatorTaskInterventionOutputSchema = z.object({
  request: humanNeededSchema
}).strict()

export const projectWorkerTaskDecisionInputSchema = z.object({
  taskId: taskIdSchema,
  executionId: executionIdSchema,
  decision: z.enum(['accepted', 'rejected'])
}).strict()

export const projectWorkerTaskDecisionOutputSchema = z.object({
  task: taskSchema
}).strict()

export const projectWorkerAdmissionModeUpdateInputSchema = z.object({
  mode: z.enum(['manual', 'automatic'])
}).strict()

export const projectWorkerAdmissionModeUpdateOutputSchema = z.object({
  mode: z.enum(['manual', 'automatic'])
}).strict()

export type ProjectCoordinatorWorkspace = z.infer<typeof projectCoordinatorWorkspaceSchema>
export type ProjectCoordinatorProjectCreateInput = z.input<typeof projectCoordinatorProjectCreateInputSchema>
export type ProjectCoordinatorProjectCreate = z.output<typeof projectCoordinatorProjectCreateInputSchema>
export type ProjectCoordinatorHumanAnswerInput = z.input<typeof projectCoordinatorHumanAnswerInputSchema>
export type ProjectCoordinatorHumanAnswer = z.output<typeof projectCoordinatorHumanAnswerInputSchema>
export type ProjectCoordinatorRecordReviewInput = z.input<typeof projectCoordinatorRecordReviewInputSchema>
export type ProjectCoordinatorRecordReview = z.output<typeof projectCoordinatorRecordReviewInputSchema>
export type ProjectCoordinatorProjectResumeInput = z.input<typeof projectCoordinatorProjectResumeInputSchema>
export type ProjectCoordinatorProjectResume = z.output<typeof projectCoordinatorProjectResumeInputSchema>
export type ProjectCoordinatorTaskInterventionInput = z.input<typeof projectCoordinatorTaskInterventionInputSchema>
export type ProjectCoordinatorTaskIntervention = z.output<typeof projectCoordinatorTaskInterventionInputSchema>
export type ProjectWorkerTaskDecisionInput = z.input<typeof projectWorkerTaskDecisionInputSchema>
export type ProjectWorkerTaskDecision = z.output<typeof projectWorkerTaskDecisionInputSchema>
export type ProjectWorkerAdmissionModeUpdateInput = z.input<typeof projectWorkerAdmissionModeUpdateInputSchema>
export type ProjectWorkerAdmissionModeUpdate = z.output<typeof projectWorkerAdmissionModeUpdateInputSchema>

export const workerManualRecoveryFailInputSchema = z.object({
  taskId: taskIdSchema,
  executionId: executionIdSchema,
  journalUpdatedAt: timestampSchema
}).strict()

export const workerManualRecoveryFailOutputSchema = z.object({
  taskId: taskIdSchema,
  executionId: executionIdSchema,
  status: z.literal('failed'),
  revision: revisionSchema
}).strict()

export const coordinatorTaskRetryInputSchema = z.object({
  taskId: taskIdSchema,
  executionId: executionIdSchema
}).strict()

export const coordinatorTaskRetryOutputSchema = z.object({
  taskId: taskIdSchema,
  previousExecutionId: executionIdSchema,
  executionId: executionIdSchema,
  assigneeAgentId: agentIdSchema,
  status: z.literal('offered'),
  revision: revisionSchema
}).strict()
