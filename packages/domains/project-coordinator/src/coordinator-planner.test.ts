import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type {
  AgentInboxMessage,
  ProjectCapabilityDirectory,
  ProjectCoordinationView
} from '@sciforge/collaboration-contracts'
import type {
  DomainMainAgentExecutionHost,
  DomainMainAgentExecutionRequest,
  DomainMainAgentExecutionResult
} from '@sciforge/domain-sdk/agent-execution'
import { AgentCoordinatorPlanner, NoCoordinatorActionError } from './coordinator-planner.js'

const PROJECT_ID = 'prj_1234567890ab'
const AGENT_ID = 'agt_1234567890ab'
const INBOX_ID = 'ibx_1234567890ab'

describe('AgentCoordinatorPlanner', () => {
  it('publishes the exact strict output contract and parses a valid plan', async () => {
    const execution = fakeExecution([completed(validPlan())])
    const planner = new AgentCoordinatorPlanner(execution.host, trigger())

    const plan = await planner.plan(context())

    assert.equal(plan.projectId, PROJECT_ID)
    assert.equal(plan.basedOnProjectRevision, 7)
    assert.equal(plan.tasks[0]?.assigneeAgentId, AGENT_ID)
    assert.deepEqual(plan.tasks[0]?.requiredCapabilities.capabilityIds, [
      'runtime.file.change',
      'sciforge.project-runtime.v1'
    ])
    const prompt = execution.requests[0]?.prompt ?? ''
    assert.match(prompt, /JSON Schema/)
    assert.match(prompt, /"assigneeAgentId"/)
    assert.match(prompt, /"completionCriteria"/)
    assert.match(prompt, /"requiredCapabilities"/)
    assert.doesNotMatch(prompt, /"assignedAgentId"/)
    assert.doesNotMatch(prompt, /"acceptanceCriteria"/)
  })

  it('retries once with the same schema and complete A context', async () => {
    const execution = fakeExecution([
      completed('{"kind":"plan","projectId":"wrong","plan":[]}'),
      completed(validPlan())
    ])
    const planner = new AgentCoordinatorPlanner(execution.host, trigger())

    await planner.plan(context())

    assert.equal(execution.requests.length, 2)
    const repair = execution.requests[1]?.prompt ?? ''
    assert.match(repair, /prior response did not satisfy/)
    assert.match(repair, /JSON Schema/)
    assert.match(repair, new RegExp(PROJECT_ID))
    assert.match(repair, new RegExp(AGENT_ID))
    assert.match(repair, /project_capability_directory/)
  })

  it('preserves the explicit no-action outcome', async () => {
    const execution = fakeExecution([completed('{"kind":"no_action","reason":"No eligible work."}')])
    const planner = new AgentCoordinatorPlanner(execution.host, trigger())

    await assert.rejects(
      planner.plan(context()),
      (error: unknown) => error instanceof NoCoordinatorActionError && error.reason === 'No eligible work.'
    )
  })
})

function fakeExecution(results: readonly DomainMainAgentExecutionResult[]): Readonly<{
  host: DomainMainAgentExecutionHost
  requests: DomainMainAgentExecutionRequest[]
}> {
  const requests: DomainMainAgentExecutionRequest[] = []
  let index = 0
  return {
    requests,
    host: {
      capabilities: async () => ({ runtimeId: 'codex', capabilities: [] }),
      run: async (request) => {
        requests.push(request)
        const result = results[index++]
        if (!result) throw new Error('Unexpected Agent Runtime call.')
        return result
      }
    }
  }
}

function completed(text: string): DomainMainAgentExecutionResult {
  return {
    runtimeId: 'codex',
    threadId: 'thread-test',
    turnId: 'turn-test',
    state: 'completed',
    text
  }
}

function validPlan(): string {
  return JSON.stringify({
    kind: 'plan',
    objective: 'Verify the Cloud-to-Coordinator flow.',
    tasks: [{
      assigneeAgentId: AGENT_ID,
      title: 'Verify collaboration flow',
      objective: 'Execute the offered Task and return structured evidence.',
      completionCriteria: ['Return a structured result.'],
      dependencyTaskIds: [],
      requiredCapabilities: {
        capabilityIds: ['runtime.file.change'],
        vpnAccessIds: [],
        slurmClusterIds: [],
        requiredResourceRefIds: []
      },
      resourceRefIds: []
    }]
  })
}

function trigger(): AgentInboxMessage {
  return {
    schemaVersion: 1,
    type: 'inbox_message',
    inboxMessageId: INBOX_ID,
    recipientType: 'agent',
    recipientAgentId: AGENT_ID,
    sequence: 1,
    status: 'pending',
    disposition: 'active',
    createdAt: '2026-08-22T00:00:00.000Z',
    payload: {
      protocolVersion: '1.0',
      type: 'project.started',
      projectId: PROJECT_ID,
      revision: 7
    }
  }
}

function context(): Readonly<{
  view: ProjectCoordinationView
  capabilities: ProjectCapabilityDirectory
}> {
  return {
    view: {
      schemaVersion: 1,
      type: 'project_coordination_view',
      projectId: PROJECT_ID,
      projectRevision: 7,
      project: {
        schemaVersion: 1,
        revision: 7,
        createdAt: '2026-08-22T00:00:00.000Z',
        updatedAt: '2026-08-22T00:00:00.000Z',
        type: 'project',
        projectId: PROJECT_ID,
        ownerUserId: 'usr_1234567890ab',
        displayName: 'BC acceptance',
        goal: 'Verify collaboration.',
        memberUserIds: ['usr_1234567890ab'],
        coordinatorAgentId: AGENT_ID,
        status: 'active',
        budget: {
          maxTasks: 5,
          maxTasksPerRound: 3,
          maxCoordinationRounds: 3,
          maxTaskRetries: 1
        }
      },
      members: [{
        userId: 'usr_1234567890ab',
        displayName: 'Owner',
        role: 'owner',
        active: true
      }],
      tasks: [],
      records: [],
      humanRequests: [],
      humanAnswers: [],
      readAt: '2026-08-22T00:00:00.000Z'
    },
    capabilities: {
      schemaVersion: 1,
      type: 'project_capability_directory',
      projectId: PROJECT_ID,
      projectRevision: 7,
      agents: []
    }
  }
}
