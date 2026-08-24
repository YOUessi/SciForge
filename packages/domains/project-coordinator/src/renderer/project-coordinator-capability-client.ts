import type { DomainRendererCapabilityInvoker } from '@sciforge/domain-sdk/host'
import type { z } from 'zod'
import {
  PROJECT_COORDINATOR_CAPABILITY_IDS,
  projectCoordinatorHumanAnswerInputSchema,
  projectCoordinatorHumanAnswerOutputSchema,
  projectCoordinatorProjectResumeInputSchema,
  projectCoordinatorProjectResumeOutputSchema,
  projectCoordinatorRecordReviewInputSchema,
  projectCoordinatorRecordReviewOutputSchema,
  projectCoordinatorTaskInterventionInputSchema,
  projectCoordinatorTaskInterventionOutputSchema,
  projectCoordinatorWorkspaceReadInputSchema,
  projectCoordinatorWorkspaceSchema,
  projectWorkerAdmissionModeUpdateInputSchema,
  projectWorkerAdmissionModeUpdateOutputSchema,
  projectWorkerTaskDecisionInputSchema,
  projectWorkerTaskDecisionOutputSchema,
  type ProjectCoordinatorHumanAnswerInput,
  type ProjectCoordinatorProjectResumeInput,
  type ProjectCoordinatorRecordReviewInput,
  type ProjectCoordinatorTaskInterventionInput,
  type ProjectCoordinatorWorkspace,
  type ProjectWorkerAdmissionModeUpdateInput,
  type ProjectWorkerTaskDecisionInput
} from '../contract.js'

const contracts = Object.freeze({
  workspaceRead: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workspaceRead,
    effect: 'read' as const,
    inputSchema: projectCoordinatorWorkspaceReadInputSchema,
    outputSchema: projectCoordinatorWorkspaceSchema
  }),
  humanAnswer: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.humanAnswer,
    effect: 'external-write' as const,
    inputSchema: projectCoordinatorHumanAnswerInputSchema,
    outputSchema: projectCoordinatorHumanAnswerOutputSchema
  }),
  recordReview: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.projectRecordReview,
    effect: 'external-write' as const,
    inputSchema: projectCoordinatorRecordReviewInputSchema,
    outputSchema: projectCoordinatorRecordReviewOutputSchema
  }),
  projectResume: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.projectResume,
    effect: 'external-write' as const,
    inputSchema: projectCoordinatorProjectResumeInputSchema,
    outputSchema: projectCoordinatorProjectResumeOutputSchema
  }),
  taskIntervention: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.taskInterventionRequest,
    effect: 'external-write' as const,
    inputSchema: projectCoordinatorTaskInterventionInputSchema,
    outputSchema: projectCoordinatorTaskInterventionOutputSchema
  }),
  workerTaskDecision: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workerTaskDecision,
    effect: 'external-write' as const,
    inputSchema: projectWorkerTaskDecisionInputSchema,
    outputSchema: projectWorkerTaskDecisionOutputSchema
  }),
  workerAdmissionModeUpdate: Object.freeze({
    actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workerAdmissionModeUpdate,
    effect: 'external-write' as const,
    inputSchema: projectWorkerAdmissionModeUpdateInputSchema,
    outputSchema: projectWorkerAdmissionModeUpdateOutputSchema
  })
})

const CONFIRMED = Object.freeze({ approval: Object.freeze({ mode: 'confirmation' as const }) })

export type ProjectCoordinatorRendererClient = Readonly<{
  readWorkspace(projectId?: string): Promise<ProjectCoordinatorWorkspace>
  answerHumanRequest(input: ProjectCoordinatorHumanAnswerInput): Promise<z.infer<typeof projectCoordinatorHumanAnswerOutputSchema>>
  reviewRecord(input: ProjectCoordinatorRecordReviewInput): Promise<z.infer<typeof projectCoordinatorRecordReviewOutputSchema>>
  resumeProject(input: ProjectCoordinatorProjectResumeInput): Promise<z.infer<typeof projectCoordinatorProjectResumeOutputSchema>>
  requestTaskIntervention(input: ProjectCoordinatorTaskInterventionInput): Promise<z.infer<typeof projectCoordinatorTaskInterventionOutputSchema>>
  decideWorkerTask(input: ProjectWorkerTaskDecisionInput): Promise<z.infer<typeof projectWorkerTaskDecisionOutputSchema>>
  updateWorkerAdmissionMode(input: ProjectWorkerAdmissionModeUpdateInput): Promise<z.infer<typeof projectWorkerAdmissionModeUpdateOutputSchema>>
}>

export function createProjectCoordinatorRendererClient(
  invoker: DomainRendererCapabilityInvoker
): ProjectCoordinatorRendererClient {
  return Object.freeze({
    readWorkspace: (projectId) => invoker.invoke(
      contracts.workspaceRead,
      projectId ? { projectId } : {}
    ),
    answerHumanRequest: (input) => invoker.invoke(contracts.humanAnswer, input, CONFIRMED),
    reviewRecord: (input) => invoker.invoke(contracts.recordReview, input, CONFIRMED),
    resumeProject: (input) => invoker.invoke(contracts.projectResume, input, CONFIRMED),
    requestTaskIntervention: (input) => invoker.invoke(contracts.taskIntervention, input, CONFIRMED),
    decideWorkerTask: (input) => invoker.invoke(contracts.workerTaskDecision, input, CONFIRMED),
    updateWorkerAdmissionMode: (input) => invoker.invoke(contracts.workerAdmissionModeUpdate, input, CONFIRMED)
  })
}

export const projectCoordinatorRendererContracts = contracts
