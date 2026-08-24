import { lazy, type ReactElement } from 'react'
import { Workflow } from 'lucide-react'
import type { DomainRendererHost } from '@sciforge/domain-sdk/host'
import {
  defineTrustedRendererDomainPackageEntry,
  type DomainRendererCommandHandler,
  type DomainRendererWorkbenchRightPanelValue,
  type DomainRendererWorkbenchToolbarActionValue,
  type TrustedRendererDomainPackageEntry
} from '@sciforge/domain-sdk/renderer'
import {
  PROJECT_COORDINATOR_I18N_CONTRIBUTION,
  PROJECT_COORDINATOR_OPEN_COMMAND_CONTRIBUTION,
  PROJECT_COORDINATOR_RIGHT_PANEL_CONTRACT,
  PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION,
  PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRACT,
  PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRIBUTION,
  domainPackageDefinition
} from '../definition.js'
import { createProjectCoordinatorRendererClient } from './project-coordinator-capability-client.js'
import {
  projectCoordinatorI18nResourceContribution,
  type ProjectCoordinatorI18nResourceContribution
} from './messages.js'

const ProjectCoordinatorPanel = lazy(() => import('./ProjectCoordinatorPanel.js').then((module) => ({
  default: module.ProjectCoordinatorPanel
})))

type RightPanelContribution = DomainRendererWorkbenchRightPanelValue<ReactElement>
type ToolbarContribution = DomainRendererWorkbenchToolbarActionValue<typeof Workflow>
type RendererContribution =
  | RightPanelContribution
  | ToolbarContribution
  | DomainRendererCommandHandler
  | ProjectCoordinatorI18nResourceContribution

export function createProjectCoordinatorRightPanelContribution(
  host: DomainRendererHost
): RightPanelContribution {
  const client = createProjectCoordinatorRendererClient(host.capabilityInvoker)
  return Object.freeze({
    render: ({ className, onCollapse }) => (
      <ProjectCoordinatorPanel client={client} className={className} onCollapse={onCollapse} />
    )
  })
}

export function createProjectCoordinatorOpenCommand(
  host: DomainRendererHost
): DomainRendererCommandHandler {
  return Object.freeze({
    execute: ({ sessionId }) => {
      if (!sessionId || !host.workbench) return
      host.workbench.openRightPanel({
        contributionId: PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION.id,
        sessionId
      })
    },
    isAvailable: ({ sessionId }) => Boolean(sessionId && host.workbench),
    isActive: ({ activeSurface }) => activeSurface?.kind === 'right-panel' &&
      activeSurface.contributionId === PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION.id
  })
}

export function createDomainRendererEntry(
  host: DomainRendererHost
): TrustedRendererDomainPackageEntry<RendererContribution> {
  return defineTrustedRendererDomainPackageEntry<RendererContribution>({
    definition: domainPackageDefinition,
    contributions: [
      {
        ...PROJECT_COORDINATOR_RIGHT_PANEL_CONTRIBUTION,
        contract: PROJECT_COORDINATOR_RIGHT_PANEL_CONTRACT,
        value: createProjectCoordinatorRightPanelContribution(host)
      },
      {
        ...PROJECT_COORDINATOR_OPEN_COMMAND_CONTRIBUTION,
        value: createProjectCoordinatorOpenCommand(host)
      },
      {
        ...PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRIBUTION,
        contract: PROJECT_COORDINATOR_TOOLBAR_ACTION_CONTRACT,
        value: Object.freeze({ icon: Workflow })
      },
      {
        ...PROJECT_COORDINATOR_I18N_CONTRIBUTION,
        value: projectCoordinatorI18nResourceContribution
      }
    ]
  })
}

export * from './ProjectCoordinatorPanel.js'
export * from './project-coordinator-capability-client.js'
export * from './messages.js'
