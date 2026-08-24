import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { getI18n, setI18n } from 'react-i18next'

import type {
  ProjectCoordinatorHumanAnswerInput,
  ProjectCoordinatorRecordReviewInput,
  ProjectCoordinatorWorkspace
} from '../contract.js'
import { ProjectCoordinatorPanel } from './ProjectCoordinatorPanel.js'
import { projectCoordinatorI18nResourceContribution } from './messages.js'
import type { ProjectCoordinatorRendererClient } from './project-coordinator-capability-client.js'

test('panel exposes the complete human-facing B workflow without transport internals', async () => {
  const browser = new Window({ url: 'http://localhost/' })
  const previous = installDom(browser)
  const answers: unknown[] = []
  const reviews: unknown[] = []
  const interventions: unknown[] = []
  const workspace = workspaceFixture()
  const client = {
    readWorkspace: async () => workspace,
    answerHumanRequest: async (input: ProjectCoordinatorHumanAnswerInput) => {
      answers.push(input)
      return {} as never
    },
    reviewRecord: async (input: ProjectCoordinatorRecordReviewInput) => {
      reviews.push(input)
      return {} as never
    },
    resumeProject: async () => { throw new Error('not used') },
    requestTaskIntervention: async (input: unknown) => {
      interventions.push(input)
      return {} as never
    }
  } as unknown as ProjectCoordinatorRendererClient
  const container = browser.document.createElement('div')
  browser.document.body.append(container)
  const root = createRoot(container as unknown as Element)
  const previousI18n = getI18n()
  installTestI18n('zh')

  try {
    await act(async () => {
      root.render(createElement(ProjectCoordinatorPanel, { client }))
    })

    const text = container.textContent ?? ''
    assert.match(text, /GUI 真实科研项目/u)
    assert.match(text, /比较两种分析方案并形成可复核结论/u)
    assert.match(text, /项目负责人 usr_owner/u)
    assert.match(text, /Coordinator Agent agt_coord/u)
    assert.match(text, /项目负责人/u)
    assert.match(text, /Linux GPU Worker/u)
    assert.match(text, /server · linux\/x64 · project\.worker\.v1, gpu\.cuda/u)
    assert.match(text, /推荐 agt_worker/u)
    assert.match(text, /理由：该 Worker 在线，具备 project\.worker\.v1 与 GPU 能力/u)
    assert.match(text, /待负责人确认/u)
    assert.match(text, /批准/u)
    assert.match(text, /拒绝/u)
    assert.match(text, /B 建议：通过。验收标准已有完整证据/u)
    assert.match(text, /拒绝并重做/u)
    assert.match(text, /请求原 Worker 重试/u)
    assert.match(text, /重新分派/u)
    assert.doesNotMatch(text, /发起项目|创建并开始协调|项目名称/u)
    assert.doesNotMatch(text, /Inbox ACK|execution fence|durable journal/u)

    await click(buttonNamed(container, '批准'), browser)
    assert.equal(answers.length, 1)
    assert.deepEqual(answers[0], {
      humanRequestId: 'hrq_fixture1234567890',
      requestRevision: 1,
      decision: 'approve',
      answer: '批准 Coordinator 建议。'
    })

    await click(buttonNamed(container, '通过'), browser)
    assert.equal(reviews.length, 1)
    assert.deepEqual(reviews[0], {
      projectRecordId: 'rec_fixture1234567890',
      expectedRevision: 1,
      decision: 'accepted'
    })

    await click(buttonNamed(container, '请求原 Worker 重试'), browser)
    assert.equal(interventions.length, 1)
    assert.deepEqual(interventions[0], {
      projectId: 'prj_fixture1234567890',
      taskId: 'tsk_failed1234567890',
      executionId: 'exe_failed1234567890',
      action: 'retry'
    })
  } finally {
    await act(async () => root.unmount())
    setI18n(previousI18n)
    restoreDom(previous)
    browser.close()
  }
})

test('project coordinator renderer resources keep English and Chinese keys aligned', () => {
  const { en, zh } = projectCoordinatorI18nResourceContribution.resources
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

function installTestI18n(locale: 'en' | 'zh'): void {
  const resource = projectCoordinatorI18nResourceContribution.resources[locale]
  const translate = (
    key: string | readonly string[],
    options?: Readonly<Record<string, unknown>>
  ): string => {
    const resolvedKey = typeof key === 'string' ? key : key.at(-1) ?? ''
    const template = resource[resolvedKey as keyof typeof resource] ?? resolvedKey
    let result: string = template
    for (const [name, replacement] of Object.entries(options ?? {})) {
      result = result.replaceAll(`{{${name}}}`, String(replacement))
    }
    return result
  }
  setI18n({
    isInitialized: true,
    language: locale,
    languages: [locale],
    options: {
      defaultNS: 'common',
      ns: ['common'],
      react: { bindI18n: '', bindI18nStore: '', useSuspense: false }
    },
    getFixedT: () => translate,
    hasLoadedNamespace: () => true
  } as never)
}

function workspaceFixture(): ProjectCoordinatorWorkspace {
  return {
    runtime: {
      active: true,
      connected: true,
      userId: 'usr_owner1234567890',
      agentId: 'agt_coordinator1234567890',
      runningWorkerExecutions: 0,
      pendingWorkerExecutions: 0,
      pendingCoordinatorPlans: 1
    },
    projects: [{
      view: {
        schemaVersion: 1,
        type: 'project_coordination_view',
        projectId: 'prj_fixture1234567890',
        projectRevision: 3,
        project: {
          id: 'prj_fixture1234567890',
          revision: 3,
          createdAt: '2026-08-24T00:00:00.000Z',
          updatedAt: '2026-08-24T00:01:00.000Z',
          type: 'project',
          projectId: 'prj_fixture1234567890',
          ownerUserId: 'usr_owner1234567890',
          displayName: 'GUI 真实科研项目',
          goal: '比较两种分析方案并形成可复核结论',
          memberUserIds: ['usr_owner1234567890', 'usr_worker1234567890'],
          coordinatorAgentId: 'agt_coordinator1234567890',
          status: 'active',
          budget: {
            maxTasks: 4,
            maxTasksPerRound: 2,
            maxCoordinationRounds: 2,
            maxTaskRetries: 1
          }
        },
        members: [
          { userId: 'usr_owner1234567890', displayName: '项目负责人', role: 'owner', active: true },
          { userId: 'usr_worker1234567890', displayName: '执行成员', role: 'member', active: true }
        ],
        tasks: [{
          id: 'tsk_fixture1234567890',
          revision: 5,
          createdAt: '2026-08-24T00:02:00.000Z',
          updatedAt: '2026-08-24T00:03:00.000Z',
          type: 'task',
          taskId: 'tsk_fixture1234567890',
          projectId: 'prj_fixture1234567890',
          executionId: 'exe_fixture1234567890',
          title: '比较分析结果',
          objective: '运行比较并回传结构化证据',
          completionCriteria: [{ criterionId: 'crt_fixture1234567890', text: '结论附带证据' }],
          dependencyTaskIds: [],
          requiredCapabilities: {
            capabilityIds: ['project.worker.v1'],
            osFamilies: ['linux'],
            architectures: ['x64'],
            minCpuCores: 4,
            minMemoryGB: 8,
            gpu: { required: true, minMemoryGB: 8 },
            vpnAccessIds: [],
            slurmClusterIds: [],
            accessibleResourceRefIds: []
          },
          resourceRefIds: [],
          assigneeAgentId: 'agt_worker1234567890',
          status: 'succeeded',
          retryCount: 0,
          maxRetries: 1,
          deadlineAt: '2026-08-25T00:00:00.000Z',
          progress: { percent: 100, summary: '比较完成', reportedAt: '2026-08-24T00:03:00.000Z' },
          resultSummary: '方案 A 的稳定性更高。',
          resultProjectRecordId: 'rec_fixture1234567890'
        }, {
          id: 'tsk_failed1234567890',
          revision: 4,
          createdAt: '2026-08-24T00:02:00.000Z',
          updatedAt: '2026-08-24T00:03:00.000Z',
          type: 'task',
          taskId: 'tsk_failed1234567890',
          projectId: 'prj_fixture1234567890',
          executionId: 'exe_failed1234567890',
          title: '失败路径验证',
          objective: '验证负责人可以请求重试或重新分派',
          completionCriteria: [{ criterionId: 'crt_failed1234567890', text: '失败后进入人工干预' }],
          dependencyTaskIds: [],
          requiredCapabilities: {
            capabilityIds: ['project.worker.v1'],
            osFamilies: ['linux'],
            architectures: ['x64'],
            minCpuCores: 4,
            minMemoryGB: 8,
            gpu: { required: false },
            vpnAccessIds: [],
            slurmClusterIds: [],
            accessibleResourceRefIds: []
          },
          resourceRefIds: [],
          assigneeAgentId: 'agt_worker1234567890',
          status: 'failed',
          retryCount: 0,
          maxRetries: 1,
          deadlineAt: '2026-08-25T00:00:00.000Z',
          safeFailureCode: 'agent_runtime_failed',
          safeFailureSummary: 'Worker 返回了可重试的安全失败摘要。'
        }],
        records: [{
          id: 'rec_fixture1234567890',
          revision: 1,
          createdAt: '2026-08-24T00:03:00.000Z',
          updatedAt: '2026-08-24T00:03:00.000Z',
          type: 'project_record',
          projectRecordId: 'rec_fixture1234567890',
          projectId: 'prj_fixture1234567890',
          kind: 'task_result',
          status: 'proposed',
          body: '方案 A 的稳定性更高，建议采用。',
          authorUserId: 'usr_worker1234567890',
          authorAgentId: 'agt_worker1234567890',
          sourceTaskId: 'tsk_fixture1234567890',
          sourceExecutionId: 'exe_fixture1234567890',
          sourceRevision: 5,
          criterionEvidence: [{
            criterionId: 'crt_fixture1234567890',
            summary: '三轮运行均复现同一结论。',
            resourceRefIds: []
          }],
          resourceRefIds: [],
          logSummary: '运行成功，无敏感日志。',
          acceptedByUserId: null,
          acceptedByAgentId: null,
          acceptedAt: null
        }],
        humanRequests: [{
          id: 'hrq_fixture1234567890',
          revision: 1,
          createdAt: '2026-08-24T00:01:00.000Z',
          updatedAt: '2026-08-24T00:01:00.000Z',
          type: 'human_needed',
          humanRequestId: 'hrq_fixture1234567890',
          projectId: 'prj_fixture1234567890',
          taskId: null,
          executionId: null,
          sourceKind: 'coordinator',
          sourceInboxMessageId: 'ibx_fixture1234567890',
          requestedByAgentId: 'agt_coordinator1234567890',
          requestedUserId: 'usr_owner1234567890',
          prompt: '是否批准将比较任务交给 Linux GPU Worker？',
          status: 'pending',
          expiresAt: '2026-08-25T00:00:00.000Z',
          answeredAt: null,
          confirmableAction: {
            type: 'task.create',
            projectId: 'prj_fixture1234567890',
            digest: 'a'.repeat(64)
          }
        }],
        humanAnswers: [],
        readAt: '2026-08-24T00:04:00.000Z'
      },
      capabilities: {
        schemaVersion: 1,
        type: 'project_capability_directory',
        projectId: 'prj_fixture1234567890',
        projectRevision: 3,
        agents: [{
          agentId: 'agt_worker1234567890',
          ownerUserId: 'usr_worker1234567890',
          displayName: 'Linux GPU Worker',
          nodeType: 'server',
          capabilities: ['project.worker.v1', 'gpu.cuda'],
          status: 'online',
          lastSeenAt: '2026-08-24T00:03:59.000Z',
          revision: 4,
          profile: {
            id: 'acp_fixture1234567890',
            revision: 4,
            createdAt: '2026-08-24T00:00:00.000Z',
            updatedAt: '2026-08-24T00:03:59.000Z',
            type: 'agent_capability_profile',
            agentCapabilityProfileId: 'acp_fixture1234567890',
            agentId: 'agt_worker1234567890',
            ownerUserId: 'usr_worker1234567890',
            nodeType: 'server',
            os: { family: 'linux', architecture: 'x64' },
            cpu: { logicalCores: 16 },
            memory: { totalGB: 64 },
            capabilities: [{ capabilityId: 'project.worker.v1', evidence: { kind: 'self_reported' } }],
            gpu: [{ vendor: 'NVIDIA', model: 'A100', memoryGB: 40, evidence: { kind: 'self_reported' } }],
            vpnAccessIds: [],
            slurmClusterIds: [],
            accessibleResourceRefIds: [],
            resultReturnPolicy: {
              status: true,
              summary: true,
              logSummary: true,
              resourceReferences: true,
              rawLogs: false,
              localFiles: false
            },
            reportedAt: '2026-08-24T00:00:00.000Z',
            expiresAt: '2026-08-25T00:00:00.000Z'
          }
        }]
      },
      plans: [{
        sourceInboxMessageId: 'ibx_fixture1234567890',
        state: 'awaiting_confirmations',
        projectId: 'prj_fixture1234567890',
        basedOnProjectRevision: 3,
        objective: '比较两种分析方案并形成可复核结论',
        tasks: [{
          title: '比较分析结果',
          objective: '运行比较并回传结构化证据',
          completionCriteria: [{ criterionId: 'crt_fixture1234567890', text: '结论附带证据' }],
          dependencyTaskIds: [],
          requiredCapabilities: {
            capabilityIds: ['project.worker.v1'],
            osFamilies: ['linux'],
            architectures: ['x64'],
            minCpuCores: 4,
            minMemoryGB: 8,
            gpu: { required: true, minMemoryGB: 8 },
            vpnAccessIds: [],
            slurmClusterIds: [],
            accessibleResourceRefIds: []
          },
          resourceRefIds: [],
          assigneeAgentId: 'agt_worker1234567890',
          recommendationReason: '该 Worker 在线，具备 project.worker.v1 与 GPU 能力'
        }],
        actions: [{
          taskIndex: 0,
          state: 'awaiting_confirmation',
          humanRequestId: 'hrq_fixture1234567890',
          humanRequestExpiresAt: '2026-08-25T00:00:00.000Z'
        }],
        savedAt: '2026-08-24T00:01:00.000Z',
        updatedAt: '2026-08-24T00:01:00.000Z'
      }],
      resultSuggestions: [{
        projectRecordId: 'rec_fixture1234567890',
        taskId: 'tsk_fixture1234567890',
        recommendation: 'accept',
        reason: '验收标准已有完整证据'
      }]
    }],
    unavailableProjects: []
  } as unknown as ProjectCoordinatorWorkspace
}

function buttonNamed(container: { querySelectorAll(selector: string): NodeListOf<Element> }, name: string): Element {
  const button = [...container.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === name)
  assert.ok(button, `Expected button named ${name}`)
  return button
}

async function click(element: Element, browser: Window): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new browser.MouseEvent('click', { bubbles: true }) as unknown as Event)
  })
}

type PreviousGlobals = Readonly<{
  window: typeof globalThis.window
  document: typeof globalThis.document
  HTMLElement: typeof globalThis.HTMLElement
  Node: typeof globalThis.Node
  Event: typeof globalThis.Event
  MouseEvent: typeof globalThis.MouseEvent
  IS_REACT_ACT_ENVIRONMENT: unknown
}>

function installDom(browser: Window): PreviousGlobals {
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  }
  Object.assign(globalThis, {
    window: browser as unknown as typeof globalThis.window,
    document: browser.document as unknown as typeof globalThis.document,
    HTMLElement: browser.HTMLElement as unknown as typeof globalThis.HTMLElement,
    Node: browser.Node as unknown as typeof globalThis.Node,
    Event: browser.Event as unknown as typeof globalThis.Event,
    MouseEvent: browser.MouseEvent as unknown as typeof globalThis.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true
  })
  return previous
}

function restoreDom(previous: PreviousGlobals): void {
  Object.assign(globalThis, previous)
}
