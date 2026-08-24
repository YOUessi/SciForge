import assert from 'node:assert/strict'
import test from 'node:test'
import type { ReactElement } from 'react'
import type { DomainRendererHost } from '@sciforge/domain-sdk/host'

import {
  PROJECT_COORDINATOR_I18N_CONTRIBUTION,
  PROJECT_COORDINATOR_OPEN_COMMAND_CONTRIBUTION,
  PROJECT_COORDINATOR_RIGHT_PANEL_CONTRACT,
  PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION,
  PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRACT,
  PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRIBUTION
} from '../definition.js'
import {
  createDomainRendererEntry,
  createProjectCoordinatorOpenCommand
} from './index.js'

test('renderer entry independently owns panel, command, toolbar, and translations', () => {
  const entry = createDomainRendererEntry(rendererHost([]))
  assert.equal(entry.process, 'renderer')
  assert.deepEqual(
    entry.contributions.map(({ kind, id }) => ({ kind, id })),
    [
      PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION,
      PROJECT_COORDINATOR_OPEN_COMMAND_CONTRIBUTION,
      PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRIBUTION,
      PROJECT_COORDINATOR_I18N_CONTRIBUTION
    ].map(({ kind, id }) => ({ kind, id }))
  )

  const panelRuntime = entry.contributions.find(({ id }) =>
    id === PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION.id
  )!
  assert.deepEqual(panelRuntime.contract, PROJECT_COORDINATOR_RIGHT_PANEL_CONTRACT)
  const panel = panelRuntime.value as Readonly<{
    render(input: {
      active: boolean
      className?: string
      focused: boolean
      onCollapse(): void
      surfaceId: string
      session: { id: string; runtimeId: string }
    }): ReactElement<Record<string, unknown>>
  }>
  const rendered = panel.render({
    active: true,
    className: 'fixture-coordinator-panel',
    focused: true,
    onCollapse: () => undefined,
    surfaceId: 'surface-project-coordinator',
    session: { id: 'thread-1', runtimeId: 'codex' }
  })
  assert.equal(rendered.props.className, 'fixture-coordinator-panel')
  assert.equal(typeof rendered.props.client, 'object')
  assert.equal(typeof rendered.props.onCollapse, 'function')

  const toolbar = entry.contributions.find(({ id }) =>
    id === PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRIBUTION.id
  )!
  assert.deepEqual(toolbar.contract, PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRACT)
  assert.deepEqual(Object.keys(toolbar.value as object), ['icon'])

  const translations = entry.contributions.find(({ id }) =>
    id === PROJECT_COORDINATOR_I18N_CONTRIBUTION.id
  )!.value as { resources: { en: Record<string, string>; zh: Record<string, string> } }
  assert.equal(translations.resources.en.projectCoordinatorTitle, 'Project Coordinator')
  assert.equal(translations.resources.zh.projectCoordinatorTitle, '项目协调')
})

test('command opens the B panel only through the generic Workbench extension point', () => {
  const opened: unknown[] = []
  const command = createProjectCoordinatorOpenCommand(rendererHost(opened))

  assert.equal(command.isAvailable?.({ sessionId: 'thread-1' }), true)
  assert.equal(command.isAvailable?.({}), false)
  command.execute({ sessionId: 'thread-1' })
  assert.deepEqual(opened, [{
    contributionId: PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION.id,
    sessionId: 'thread-1'
  }])
  assert.equal(command.isActive?.({
    activeSurface: {
      kind: 'right-panel',
      contributionId: PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION.id
    }
  }), true)
})

function rendererHost(opened: unknown[]): DomainRendererHost {
  return {
    capabilityInvoker: {
      observe: async () => {
        throw new Error('not observed')
      },
      invoke: async () => {
        throw new Error('not invoked')
      }
    },
    openExternal: () => undefined,
    workbench: {
      openRightPanel: (input) => {
        opened.push(input)
      }
    }
  }
}
