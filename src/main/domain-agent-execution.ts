import type {
  DomainMainAgentExecutionHost,
  DomainMainAgentExecutionRequest,
  DomainMainAgentRuntimeCapability
} from '@sciforge/domain-sdk/agent-execution'
import { domainMainAgentRuntimeCapabilitiesSchema } from '@sciforge/domain-sdk/agent-execution'
import type { DomainPackageJsonValue } from '@sciforge/domain-sdk/contract'

import type {
  AgentRuntimeCapabilities,
  AgentRuntimeId,
  CapabilityState
} from '../shared/agent-runtime-contract'
import type { AgentRuntimeHost } from './runtime/agent-runtime/host'

type ExecutionRuntimeHost = Pick<
  AgentRuntimeHost,
  | 'interruptTurn'
  | 'capabilities'
  | 'readThreadPage'
  | 'readThreadSnapshot'
  | 'readThreadStatus'
  | 'startThread'
  | 'startTurn'
  | 'subscribeTurnLifecycle'
>

export function createDomainAgentExecutionHost(input: Readonly<{
  runtime: ExecutionRuntimeHost
  defaultRuntimeId: () => AgentRuntimeId | Promise<AgentRuntimeId>
  pollIntervalMs?: number
}>): DomainMainAgentExecutionHost {
  const pollIntervalMs = Math.max(10, input.pollIntervalMs ?? 1_000)
  return Object.freeze({
    capabilities: async () => {
      const runtimeId = requireSupportedRuntimeId(await input.defaultRuntimeId())
      return domainMainAgentRuntimeCapabilitiesSchema.parse(
        toDomainRuntimeCapabilities(await input.runtime.capabilities(runtimeId))
      )
    },
    run: async (request) => {
      if (request.signal?.aborted) {
        throw request.signal.reason ?? new Error('Agent execution aborted.')
      }
      if (request.threadId && !request.runtimeId?.trim()) {
        throw new Error('An existing Agent Session requires an explicit runtime ID.')
      }
      const runtimeId = requireSupportedRuntimeId(
        request.runtimeId?.trim() || await input.defaultRuntimeId()
      )
      const thread = request.threadId
        ? await input.runtime.readThreadSnapshot({
            runtimeId,
            threadId: request.threadId.trim()
          })
        : await input.runtime.startThread({
            runtimeId,
            ...(request.workspaceRoot ? { workspace: request.workspaceRoot } : {}),
            mode: request.mode,
            ...(request.model ? { model: request.model } : {}),
            relation: 'side',
            threadSource: 'domain-runtime',
            sidebarVisibility: request.interaction === 'reviewable' ? 'main' : 'hidden',
            ...(request.allowedTools ? { allowedTools: request.allowedTools } : {})
          })
      if (
        request.threadId &&
        request.workspaceRoot &&
        thread.workspace?.trim() !== request.workspaceRoot.trim()
      ) {
        throw new Error('The existing Agent Session does not match the expected workspace binding.')
      }

      let turnId = ''
      let terminalState: 'completed' | 'failed' | 'cancelled' | null = null
      let consecutivePolledTerminalFailures = 0
      let resolveTerminal!: () => void
      const terminal = new Promise<void>((resolve) => {
        resolveTerminal = resolve
      })
      const pendingTerminalEvents: Array<Readonly<{
        turnId: string
        state: 'completed' | 'failed' | 'cancelled'
      }>> = []
      const acceptTerminalEvent = (event: Readonly<{
        turnId: string
        state: 'completed' | 'failed' | 'cancelled'
      }>): void => {
        if (!turnId) {
          pendingTerminalEvents.push(event)
          return
        }
        if (event.turnId !== turnId || terminalState) return
        terminalState = event.state
        resolveTerminal()
      }
      const unsubscribe = input.runtime.subscribeTurnLifecycle((event) => {
        if (
          event.kind !== 'after-turn' ||
          event.state === 'rejected' ||
          event.runtimeId !== runtimeId ||
          event.threadId !== thread.id
        ) return
        acceptTerminalEvent({ turnId: event.turnId, state: event.state })
      })
      const abort = (): void => {
        if (!turnId) return
        void input.runtime.interruptTurn({
          runtimeId,
          threadId: thread.id,
          turnId,
          discard: false
        }).catch(() => undefined)
      }
      request.signal?.addEventListener('abort', abort, { once: true })
      try {
        const handle = await input.runtime.startTurn({
          runtimeId,
          threadId: thread.id,
          text: request.prompt,
          ...(request.workspaceRoot ? { workspace: request.workspaceRoot } : {}),
          mode: request.mode,
          ...(request.clientDirectiveId ? { clientDirectiveId: request.clientDirectiveId } : {}),
          ...(request.metadata === undefined
            ? {}
            : { metadata: runtimeMetadata(request.metadata) }),
          ...(request.model ? { model: request.model } : {}),
          ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
          ...(request.allowedTools ? { allowedTools: request.allowedTools } : {})
        })
        turnId = handle.turnId
        for (const event of pendingTerminalEvents) acceptTerminalEvent(event)
        if (request.signal?.aborted) abort()
        while (!terminalState) {
          await Promise.race([
            terminal,
            new Promise<void>((resolve) => setTimeout(resolve, pollIntervalMs))
          ])
          if (terminalState) break
          const detail = await input.runtime.readThreadStatus({
            runtimeId,
            threadId: thread.id
          })
          const polledStatus = detail.latestTurnId === turnId
            ? (detail.latestTurnStatus ?? detail.status)
            : detail.status
          if (polledStatus === 'completed') {
            terminalState = 'completed'
            consecutivePolledTerminalFailures = 0
          } else if (polledStatus === 'failed' || polledStatus === 'cancelled') {
            consecutivePolledTerminalFailures += 1
            if (consecutivePolledTerminalFailures >= 3) terminalState = polledStatus
          } else {
            consecutivePolledTerminalFailures = 0
          }
        }
        const page = await input.runtime.readThreadPage({
          runtimeId,
          threadId: thread.id,
          limit: 20
        })
        const items = page.turns.find((turn) => turn.id === turnId)?.items ?? []
        const finalAssistant = [...items].reverse().find((item) =>
          item.kind === 'assistant_message' && Boolean(item.text?.trim() || item.summary?.trim())
        )
        return Object.freeze({
          runtimeId,
          threadId: thread.id,
          turnId,
          state: terminalState ?? 'failed',
          text: finalAssistant?.text?.trim() || finalAssistant?.summary?.trim() || ''
        })
      } finally {
        request.signal?.removeEventListener('abort', abort)
        unsubscribe()
      }
    }
  })
}

function toDomainRuntimeCapabilities(
  runtime: AgentRuntimeCapabilities
): Readonly<{ runtimeId: string; capabilities: readonly DomainMainAgentRuntimeCapability[] }> {
  const capabilities = new Map<string, DomainMainAgentRuntimeCapability>()
  const add = (
    capabilityId: string,
    state: CapabilityState | boolean,
    summary: string,
    evidence: 'detected' | 'configured' = 'detected'
  ): void => {
    const available = typeof state === 'boolean' ? state : state.available
    if (!available) return
    capabilities.set(capabilityId, { capabilityId, evidence, summary })
  }

  add('runtime.agent.execute', true, `Canonical ${runtime.runtimeId} Agent Runtime is available.`)
  add('runtime.model.tool-calling', runtime.model.supportsToolCalling, 'Model tool calling is available.')
  add('runtime.command.execute', runtime.tools.commandExecution, 'Runtime command execution is available.')
  add('runtime.file.change', runtime.tools.fileChange, 'Runtime workspace file changes are available.')
  add('runtime.mcp', runtime.tools.mcp, 'Runtime MCP tools are configured.', 'configured')
  add('runtime.web.fetch', runtime.tools.web.fetch ?? runtime.tools.web, 'Runtime web fetch is available.')
  add('runtime.web.search', runtime.tools.web.search ?? runtime.tools.web, 'Runtime web search is available.')
  add('runtime.research', runtime.tools.research, 'Runtime research tools are configured.', 'configured')
  add('runtime.computer-use', runtime.tools.computerUse, 'Runtime computer use is available.')
  add('runtime.code-navigation', runtime.tools.codeNavigation ?? false, 'Host code navigation is available.')
  add('runtime.skills', runtime.tools.skills, 'Runtime skill discovery is available.')
  add('runtime.subagents', runtime.tools.subagents, 'Runtime subagents are configured.', 'configured')
  add('runtime.diagnostics', runtime.tools.diagnostics, 'Runtime diagnostics are available.')
  add('runtime.attachments', runtime.storage.attachments, 'Runtime attachments are available.')
  add('runtime.memory', runtime.storage.memory, 'Runtime memory is available.')
  add('runtime.checkpoints', runtime.storage.checkpoints ?? false, 'Runtime checkpoints are available.')
  add(
    'runtime.workspace-references',
    runtime.storage.workspaceReferences ?? false,
    'Host workspace references are available.'
  )

  return {
    runtimeId: runtime.runtimeId,
    capabilities: [...capabilities.values()].sort((left, right) => (
      left.capabilityId.localeCompare(right.capabilityId)
    ))
  }
}

function requireSupportedRuntimeId(value: string): AgentRuntimeId {
  if (value !== 'codex' && value !== 'claude') {
    throw new Error(`Unsupported agent runtime: ${value}`)
  }
  return value
}

function runtimeMetadata(value: DomainMainAgentExecutionRequest['metadata']): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return { value: value as DomainPackageJsonValue }
}
