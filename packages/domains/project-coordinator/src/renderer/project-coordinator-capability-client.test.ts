import assert from 'node:assert/strict'
import test from 'node:test'
import type {
  DomainRendererCapabilityContract,
  DomainRendererCapabilityInvoker
} from '@sciforge/domain-sdk/host'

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
  projectWorkerTaskDecisionOutputSchema
} from '../contract.js'
import {
  createProjectCoordinatorRendererClient,
  projectCoordinatorRendererContracts
} from './project-coordinator-capability-client.js'

test('renderer client uses only B public capabilities and confirms every external write', async () => {
  const calls: Array<Readonly<{
    actionId: string
    effect: string
    input: unknown
    options: unknown
  }>> = []
  const invoker: DomainRendererCapabilityInvoker = {
    observe: async () => {
      throw new Error('not observed')
    },
    invoke: async <TInput, TOutput>(
      contract: DomainRendererCapabilityContract<TInput, TOutput>,
      input: TInput,
      options?: unknown
    ): Promise<TOutput> => {
      calls.push({
        actionId: contract.actionId,
        effect: contract.effect,
        input,
        options
      })
      return {} as TOutput
    }
  }
  const client = createProjectCoordinatorRendererClient(invoker)
  assert.equal('createProject' in client, false)

  await client.readWorkspace('prj_fixture1234567890')
  await client.answerHumanRequest({
    humanRequestId: 'hrq_fixture1234567890',
    requestRevision: 1,
    answer: 'Approve the proposed assignment.',
    decision: 'approve'
  })
  await client.reviewRecord({
    projectRecordId: 'rec_fixture1234567890',
    expectedRevision: 1,
    decision: 'accepted'
  })
  await client.resumeProject({
    projectId: 'prj_fixture1234567890',
    expectedRevision: 2
  })
  await client.requestTaskIntervention({
    projectId: 'prj_fixture1234567890',
    taskId: 'tsk_failed1234567890',
    executionId: 'exe_failed1234567890',
    action: 'reassign',
    assigneeAgentId: 'agt_replacement1234567890'
  })
  await client.decideWorkerTask({
    taskId: 'tsk_offer_current1234567890',
    executionId: 'exe_offer_current1234567890',
    decision: 'accepted'
  })
  await client.updateWorkerAdmissionMode({ mode: 'automatic' })

  assert.deepEqual(calls, [
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workspaceRead,
      effect: 'read',
      input: { projectId: 'prj_fixture1234567890' },
      options: undefined
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.humanAnswer,
      effect: 'external-write',
      input: {
        humanRequestId: 'hrq_fixture1234567890',
        requestRevision: 1,
        answer: 'Approve the proposed assignment.',
        decision: 'approve'
      },
      options: { approval: { mode: 'confirmation' } }
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.projectRecordReview,
      effect: 'external-write',
      input: {
        projectRecordId: 'rec_fixture1234567890',
        expectedRevision: 1,
        decision: 'accepted'
      },
      options: { approval: { mode: 'confirmation' } }
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.projectResume,
      effect: 'external-write',
      input: {
        projectId: 'prj_fixture1234567890',
        expectedRevision: 2
      },
      options: { approval: { mode: 'confirmation' } }
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.taskInterventionRequest,
      effect: 'external-write',
      input: {
        projectId: 'prj_fixture1234567890',
        taskId: 'tsk_failed1234567890',
        executionId: 'exe_failed1234567890',
        action: 'reassign',
        assigneeAgentId: 'agt_replacement1234567890'
      },
      options: { approval: { mode: 'confirmation' } }
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workerTaskDecision,
      effect: 'external-write',
      input: {
        taskId: 'tsk_offer_current1234567890',
        executionId: 'exe_offer_current1234567890',
        decision: 'accepted'
      },
      options: { approval: { mode: 'confirmation' } }
    },
    {
      actionId: PROJECT_COORDINATOR_CAPABILITY_IDS.workerAdmissionModeUpdate,
      effect: 'external-write',
      input: { mode: 'automatic' },
      options: { approval: { mode: 'confirmation' } }
    }
  ])
})

test('renderer contracts reuse the strict B schemas without a second wire contract', () => {
  assert.equal('projectCreate' in projectCoordinatorRendererContracts, false)
  assert.equal(projectCoordinatorRendererContracts.workspaceRead.inputSchema, projectCoordinatorWorkspaceReadInputSchema)
  assert.equal(projectCoordinatorRendererContracts.workspaceRead.outputSchema, projectCoordinatorWorkspaceSchema)
  assert.equal(projectCoordinatorRendererContracts.humanAnswer.inputSchema, projectCoordinatorHumanAnswerInputSchema)
  assert.equal(projectCoordinatorRendererContracts.humanAnswer.outputSchema, projectCoordinatorHumanAnswerOutputSchema)
  assert.equal(projectCoordinatorRendererContracts.recordReview.inputSchema, projectCoordinatorRecordReviewInputSchema)
  assert.equal(projectCoordinatorRendererContracts.recordReview.outputSchema, projectCoordinatorRecordReviewOutputSchema)
  assert.equal(projectCoordinatorRendererContracts.projectResume.inputSchema, projectCoordinatorProjectResumeInputSchema)
  assert.equal(projectCoordinatorRendererContracts.projectResume.outputSchema, projectCoordinatorProjectResumeOutputSchema)
  assert.equal(projectCoordinatorRendererContracts.taskIntervention.inputSchema, projectCoordinatorTaskInterventionInputSchema)
  assert.equal(projectCoordinatorRendererContracts.taskIntervention.outputSchema, projectCoordinatorTaskInterventionOutputSchema)
  assert.equal(projectCoordinatorRendererContracts.workerTaskDecision.inputSchema, projectWorkerTaskDecisionInputSchema)
  assert.equal(projectCoordinatorRendererContracts.workerTaskDecision.outputSchema, projectWorkerTaskDecisionOutputSchema)
  assert.equal(projectCoordinatorRendererContracts.workerAdmissionModeUpdate.inputSchema, projectWorkerAdmissionModeUpdateInputSchema)
  assert.equal(projectCoordinatorRendererContracts.workerAdmissionModeUpdate.outputSchema, projectWorkerAdmissionModeUpdateOutputSchema)
})
