import { describe, expect, it, vi } from 'vitest'

import type { DomainMainTurnLifecycleEvent } from '@sciforge/domain-sdk/host'
import type { AgentRuntimeHost } from './runtime/agent-runtime/host'
import { createDomainAgentExecutionHost } from './domain-agent-execution'

type ExecutionRuntime = Parameters<typeof createDomainAgentExecutionHost>[0]['runtime']
type LifecycleListener = Parameters<AgentRuntimeHost['subscribeTurnLifecycle']>[0]

describe('domain Agent execution Host', () => {
  it('projects only capabilities reported by the active Runtime', async () => {
    const runtime = fakeRuntime()
    const execution = createDomainAgentExecutionHost({
      runtime,
      defaultRuntimeId: () => 'codex'
    })
    const readCapabilities = execution.capabilities
    expect(readCapabilities).toBeTypeOf('function')
    if (!readCapabilities) throw new Error('Expected the Host Runtime capability reader.')

    await expect(readCapabilities()).resolves.toEqual({
      runtimeId: 'codex',
      capabilities: [
        {
          capabilityId: 'runtime.agent.execute',
          evidence: 'detected',
          summary: 'Canonical codex Agent Runtime is available.'
        },
        {
          capabilityId: 'runtime.code-navigation',
          evidence: 'detected',
          summary: 'Host code navigation is available.'
        },
        {
          capabilityId: 'runtime.command.execute',
          evidence: 'detected',
          summary: 'Runtime command execution is available.'
        },
        {
          capabilityId: 'runtime.diagnostics',
          evidence: 'detected',
          summary: 'Runtime diagnostics are available.'
        },
        {
          capabilityId: 'runtime.file.change',
          evidence: 'detected',
          summary: 'Runtime workspace file changes are available.'
        },
        {
          capabilityId: 'runtime.model.tool-calling',
          evidence: 'detected',
          summary: 'Model tool calling is available.'
        }
      ]
    })
    expect(runtime.capabilities).toHaveBeenCalledWith('codex')
  })

  it('continues the exact Session and preserves the stable directive identity', async () => {
    let listener: LifecycleListener | undefined
    const runtime = fakeRuntime({
      subscribeTurnLifecycle: (next) => {
        listener = next
        return () => undefined
      },
      startTurn: vi.fn(async (request) => {
        await listener?.(terminalEvent(request.runtimeId, request.threadId, 'turn-1', 'completed'))
        return { threadId: request.threadId, turnId: 'turn-1' }
      })
    })
    const execution = createDomainAgentExecutionHost({
      runtime,
      defaultRuntimeId: () => 'claude'
    })

    await expect(execution.run({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      workspaceRoot: '/workspace/project',
      clientDirectiveId: 'projection:message-1',
      prompt: 'Continue this Session.'
    })).resolves.toEqual({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      turnId: 'turn-1',
      state: 'completed',
      text: 'final answer'
    })
    expect(runtime.startThread).not.toHaveBeenCalled()
    expect(runtime.startTurn).toHaveBeenCalledWith(expect.objectContaining({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      clientDirectiveId: 'projection:message-1'
    }))
  })

  it('fails closed before dispatch when an expected workspace does not match', async () => {
    const runtime = fakeRuntime({
      readThreadSnapshot: vi.fn(async () => threadSnapshot('/workspace/actual'))
    })
    const execution = createDomainAgentExecutionHost({
      runtime,
      defaultRuntimeId: () => 'codex'
    })

    await expect(execution.run({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      workspaceRoot: '/workspace/other',
      prompt: 'Do not retarget.'
    })).rejects.toThrow('does not match')
    expect(runtime.startTurn).not.toHaveBeenCalled()
  })

  it('returns an accepted failed turn as a terminal envelope', async () => {
    let listener: LifecycleListener | undefined
    const runtime = fakeRuntime({
      subscribeTurnLifecycle: (next) => {
        listener = next
        return () => undefined
      },
      startTurn: vi.fn(async (request) => {
        await listener?.(terminalEvent(request.runtimeId, request.threadId, 'turn-1', 'failed'))
        return { threadId: request.threadId, turnId: 'turn-1' }
      })
    })
    const execution = createDomainAgentExecutionHost({
      runtime,
      defaultRuntimeId: () => 'codex'
    })

    await expect(execution.run({ prompt: 'Run once.' })).resolves.toMatchObject({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      turnId: 'turn-1',
      state: 'failed'
    })
  })
})

function fakeRuntime(overrides: Partial<ExecutionRuntime> = {}): ExecutionRuntime {
  return {
    capabilities: vi.fn(async () => ({
      contractVersion: 1,
      runtimeId: 'codex',
      transport: 'jsonrpc_stdio',
      events: { live: true, replayable: true, sequenced: true, delivery: 'ipc' },
      threadMaterialization: 'after_first_user_message',
      latency: { phaseEvents: true, firstTokenMetric: true, turnDurationMetric: true },
      reasoning: { available: true, streaming: true, visibility: 'summary', source: 'runtime_summary' },
      model: { inputModalities: ['text'], outputModalities: ['text'], supportsToolCalling: true },
      tools: {
        toolCalling: true,
        commandExecution: { available: true },
        fileChange: { available: true },
        mcp: { available: false },
        web: { available: false },
        research: { available: false },
        computerUse: { available: false },
        codeNavigation: { available: true, readonly: true, operations: [], languages: [] },
        skills: { available: false },
        subagents: { available: false },
        diagnostics: { available: true }
      },
      controls: {
        interrupt: true,
        steer: true,
        approval: 'async',
        userInput: 'async',
        compact: 'noop',
        fork: false,
        review: false,
        goals: false,
        todos: false,
        resumeSession: false
      },
      guard: { execution: 'observe' },
      storage: {
        guiOwnedThreads: true,
        backendThreadIdStable: false,
        usage: true,
        attachments: { available: false },
        memory: { available: false }
      }
    })),
    interruptTurn: vi.fn(async () => undefined),
    readThreadPage: vi.fn(async () => ({
      runtimeId: 'codex',
      threadId: 'thread-fixed',
      latestSeq: 3,
      turns: [{
        id: 'turn-1',
        threadId: 'thread-fixed',
        status: 'completed',
        items: [
          { id: 'assistant-draft', kind: 'assistant_message', text: 'draft' },
          { id: 'assistant-final', kind: 'assistant_message', text: 'final answer' }
        ]
      }],
      nextCursor: null
    })),
    readThreadSnapshot: vi.fn(async () => threadSnapshot('/workspace/project')),
    readThreadStatus: vi.fn(async () => ({
      id: 'thread-fixed',
      runtimeId: 'codex',
      latestSeq: 3,
      latestTurnId: 'turn-1',
      latestTurnStatus: 'completed'
    })),
    startThread: vi.fn(async () => threadSnapshot(undefined)),
    startTurn: vi.fn(async () => ({ threadId: 'thread-fixed', turnId: 'turn-1' })),
    subscribeTurnLifecycle: vi.fn(() => () => undefined),
    ...overrides
  } as ExecutionRuntime
}

function threadSnapshot(workspace: string | undefined) {
  return {
    id: 'thread-fixed',
    runtimeId: 'codex' as const,
    title: 'Fixed Session',
    updatedAt: '2026-08-15T00:00:00.000Z',
    ...(workspace ? { workspace } : {}),
    latestSeq: 0,
    turns: []
  }
}

function terminalEvent(
  runtimeId: string,
  threadId: string,
  turnId: string,
  state: 'completed' | 'failed' | 'cancelled'
): DomainMainTurnLifecycleEvent {
  return {
    kind: 'after-turn',
    state,
    runtimeId,
    threadId,
    turnId,
    issuerEpoch: 'test-epoch',
    deliveryAttemptOrdinal: 1,
    deliveryAttemptId: 'delivery-1',
    boundaryLeaseId: 'lease-1',
    clientDirectiveId: 'directive-1',
    occurredAt: '2026-08-15T00:00:00.000Z'
  }
}
