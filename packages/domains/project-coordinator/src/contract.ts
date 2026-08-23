import { z } from 'zod'
import {
  agentIdSchema,
  executionIdSchema,
  revisionSchema,
  taskIdSchema,
  timestampSchema
} from '@sciforge/collaboration-contracts'

export const PROJECT_COORDINATOR_CAPABILITY_IDS = Object.freeze({
  statusRead: 'project.coordinator.status.read',
  failManualRecovery: 'project.worker.manual-recovery.fail',
  retryTask: 'project.coordinator.task.retry'
})

export const projectCoordinatorStatusReadInputSchema = z.object({}).strict()
export const projectCoordinatorStatusSchema = z.object({
  active: z.boolean(),
  connected: z.boolean(),
  agentId: agentIdSchema.optional(),
  runningWorkerExecutions: z.number().int().nonnegative(),
  pendingWorkerExecutions: z.number().int().nonnegative(),
  pendingCoordinatorPlans: z.number().int().nonnegative()
}).strict()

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
