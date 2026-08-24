import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  CircleDot,
  ClipboardCheck,
  FileText,
  Inbox,
  Loader2,
  RefreshCw,
  RotateCcw,
  Server,
  UserRound,
  UsersRound,
  Workflow,
  X
} from 'lucide-react'
import {
  default as React,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import type { ProjectCoordinatorWorkspace } from '../contract.js'
import type { ProjectCoordinatorRendererClient } from './project-coordinator-capability-client.js'

const INPUT = 'w-full rounded-md border border-ds-border bg-ds-surface px-2.5 py-2 text-xs text-ds-ink outline-none focus:border-ds-accent'
const PRIMARY = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-ds-accent px-2.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50'
const SECONDARY = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-ds-border bg-ds-card px-2.5 text-xs font-medium text-ds-ink hover:bg-ds-hover disabled:cursor-not-allowed disabled:opacity-50'
const DANGER = 'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-red-500/40 bg-ds-card px-2.5 text-xs font-medium text-red-500 disabled:opacity-50'
const SECTION = 'border-b border-ds-border px-3 py-3 last:border-b-0'

export type ProjectCoordinatorPanelProps = Readonly<{
  client: ProjectCoordinatorRendererClient
  className?: string
  onCollapse?: () => void
}>

export function ProjectCoordinatorPanel({
  client,
  className = '',
  onCollapse
}: ProjectCoordinatorPanelProps): ReactElement {
  const { t } = useTranslation('common')
  const [workspace, setWorkspace] = useState<ProjectCoordinatorWorkspace | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [projectLookup, setProjectLookup] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async (explicitProjectId?: string) => {
    const target = explicitProjectId ?? (selectedProjectId || undefined)
    const next = await client.readWorkspace(target)
    setWorkspace(next)
    if (!selectedProjectId && next.projects[0]) {
      setSelectedProjectId(next.projects[0].view.projectId)
    }
  }, [client, selectedProjectId])

  useEffect(() => {
    let disposed = false
    const read = async () => {
      try {
        const target = selectedProjectId || undefined
        const next = await client.readWorkspace(target)
        if (disposed) return
        setWorkspace(next)
        setError(null)
        if (!selectedProjectId && next.projects[0]) setSelectedProjectId(next.projects[0].view.projectId)
      } catch (cause) {
        if (!disposed) setError(safeError(
          cause,
          t('projectCoordinatorOperationFailed'),
          t('projectCoordinatorRedacted')
        ))
      }
    }
    void read()
    const interval = setInterval(() => {
      if (!busy) void read()
    }, 3_000)
    return () => {
      disposed = true
      clearInterval(interval)
    }
  }, [busy, client, selectedProjectId, t])

  const run = useCallback(async (key: string, action: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    try {
      await action()
      await refresh()
    } catch (cause) {
      setError(safeError(
        cause,
        t('projectCoordinatorOperationFailed'),
        t('projectCoordinatorRedacted')
      ))
    } finally {
      setBusy(null)
    }
  }, [refresh, t])

  const selected = useMemo(() => workspace?.projects.find((project) => (
    project.view.projectId === selectedProjectId
  )), [selectedProjectId, workspace])
  const isOwner = Boolean(selected && workspace?.runtime.userId === selected.view.project.ownerUserId)

  return (
    <div className={`flex h-full min-h-0 flex-col bg-ds-card text-ds-ink ${className}`} data-project-coordinator-panel="true">
      <header className="flex items-center gap-2 border-b border-ds-border px-3 py-2.5">
        <Workflow className="h-4 w-4" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{t('projectCoordinatorTitle')}</h2>
        <button type="button" className={SECONDARY} onClick={() => void refresh()} disabled={busy !== null} title={t('projectCoordinatorRefresh')}>
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
        </button>
        {onCollapse ? (
          <button type="button" className={SECONDARY} onClick={onCollapse} title={t('projectCoordinatorCollapse')}>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <section className={SECTION} data-coordinator-section="runtime">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1.5 font-medium">
              <CircleDot className="h-3.5 w-3.5" />{t('projectCoordinatorRuntime')}
            </span>
            <Status value={workspace?.runtime.connected ? 'online' : 'offline'} />
          </div>
          <div className="mt-1 grid grid-cols-2 gap-1 text-[11px] text-ds-muted">
            <span>{t('projectCoordinatorAgent')} {shortId(workspace?.runtime.agentId)}</span>
            <span>{t('projectCoordinatorPendingPlans', { count: workspace?.runtime.pendingCoordinatorPlans ?? 0 })}</span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-ds-muted">{t('projectCoordinatorWorkerAdmissionMode')}</span>
            <div className="inline-flex gap-1" role="group" aria-label={t('projectCoordinatorWorkerAdmissionMode')}>
              {(['manual', 'automatic'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={workspace?.runtime.workerAdmissionMode === mode ? PRIMARY : SECONDARY}
                  aria-pressed={workspace?.runtime.workerAdmissionMode === mode}
                  disabled={!workspace || busy !== null || workspace.runtime.workerAdmissionMode === mode}
                  onClick={() => void run(`worker-mode-${mode}`, () => client.updateWorkerAdmissionMode({ mode }))}
                >{t(mode === 'manual'
                    ? 'projectCoordinatorWorkerAdmissionManual'
                    : 'projectCoordinatorWorkerAdmissionAutomatic')}</button>
              ))}
            </div>
          </div>
          {error ? <ErrorMessage message={error} /> : null}
        </section>

        <WorkerTasks
          tasks={workspace?.workerTasks ?? []}
          busy={busy}
          onDecision={(taskId, executionId, decision) => void run(
            `worker-${taskId}-${executionId}-${decision}`,
            () => client.decideWorkerTask({ taskId, executionId, decision })
          )}
        />

        <section className={SECTION} data-coordinator-section="project-entry">
          <SectionTitle icon={<FileText className="h-4 w-4" />}>{t('projectCoordinatorProject')}</SectionTitle>
          <div className="flex gap-2">
            <input className={`${INPUT} font-mono`} placeholder={t('projectCoordinatorExistingProjectId')} value={projectLookup} onChange={(event) => setProjectLookup(event.currentTarget.value)} />
            <button type="button" className={SECONDARY} disabled={!projectLookup.trim() || busy !== null} onClick={() => {
              const id = projectLookup.trim()
              setSelectedProjectId(id)
              void run('lookup', () => refresh(id))
            }}>{t('projectCoordinatorOpen')}</button>
          </div>
        </section>

        {workspace && workspace.projects.length > 0 ? (
          <section className={SECTION} data-coordinator-section="project-selector">
            <Field label={t('projectCoordinatorCurrentProject')}>
              <select className={INPUT} value={selectedProjectId} onChange={(event) => setSelectedProjectId(event.currentTarget.value)}>
                {workspace.projects.map(({ view }) => (
                  <option key={view.projectId} value={view.projectId}>{view.project.displayName} · {view.project.status}</option>
                ))}
              </select>
            </Field>
          </section>
        ) : null}

        {selected ? (
          <>
            <ProjectOverview project={selected} busy={busy} canManage={isOwner} onResume={() => void run('resume', () => client.resumeProject({
              projectId: selected.view.projectId,
              expectedRevision: selected.view.projectRevision
            }))} />
            <MembersAndWorkers project={selected} />
            <Plans project={selected} busy={busy} canManage={isOwner} onAnswer={(requestId, revision, decision) => void run(
              `answer-${requestId}`,
              () => client.answerHumanRequest({
                humanRequestId: requestId,
                requestRevision: revision,
                decision,
                answer: decision === 'approve'
                  ? t('projectCoordinatorApproveAnswer')
                  : t('projectCoordinatorRejectAnswer')
              })
            )} />
            <Tasks project={selected} busy={busy} canManage={isOwner} onIntervention={(taskId, executionId, action, assigneeAgentId) => void run(
              `intervention-${taskId}`,
              () => client.requestTaskIntervention({
                projectId: selected.view.projectId,
                taskId,
                executionId,
                action,
                ...(assigneeAgentId ? { assigneeAgentId } : {})
              })
            )} />
            <Records project={selected} busy={busy} canManage={isOwner} onReview={(recordId, revision, decision) => void run(
              `record-${recordId}`,
              () => client.reviewRecord({
                projectRecordId: recordId,
                expectedRevision: revision,
                decision
              })
            )} />
          </>
        ) : (
          <section className={SECTION}><Empty>{t('projectCoordinatorWorkspaceEmpty')}</Empty></section>
        )}

        {workspace?.unavailableProjects.map((item) => (
          <section key={item.projectId} className={SECTION}>
            <ErrorMessage message={`${item.projectId}: ${item.message}`} />
          </section>
        ))}
      </div>
    </div>
  )
}

type ProjectWorkspace = ProjectCoordinatorWorkspace['projects'][number]
type WorkerTaskWorkspace = ProjectCoordinatorWorkspace['workerTasks'][number]

function WorkerTasks({ tasks, busy, onDecision }: Readonly<{
  tasks: readonly WorkerTaskWorkspace[]
  busy: string | null
  onDecision: (taskId: string, executionId: string, decision: 'accepted' | 'rejected') => void
}>): ReactElement {
  const { t } = useTranslation('common')
  return (
    <section className={SECTION} data-coordinator-section="worker-tasks">
      <SectionTitle icon={<Inbox className="h-4 w-4" />}>{t('projectCoordinatorWorkerTasksTitle')}</SectionTitle>
      {tasks.length ? (
        <div className="space-y-3">
          {tasks.map((entry) => (
            <div key={`${entry.taskId}:${entry.executionId}`} className="border-l-2 border-ds-border pl-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium">
                  {entry.task?.title ?? t('projectCoordinatorWorkerTaskUnavailable')}
                </span>
                <Status value={entry.phase} />
              </div>
              {entry.projectId || entry.task ? (
                <div className="mt-1 text-[11px] text-ds-muted">
                  {t('projectCoordinatorWorkerTaskSource', {
                    projectId: shortId(entry.projectId ?? entry.task?.projectId),
                    agentId: shortId(entry.task?.createdByCoordinatorAgentId)
                  })}
                </div>
              ) : null}
              {entry.task ? (
                <>
                  <p className="mt-1 whitespace-pre-wrap text-[11px] text-ds-muted">
                    {t('projectCoordinatorWorkerTaskObjective', { objective: entry.task.objective })}
                  </p>
                  <div className="mt-2 text-[11px] font-medium">{t('projectCoordinatorWorkerTaskCriteria')}</div>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-ds-muted">
                    {entry.task.completionCriteria.map((criterion) => (
                      <li key={criterion.criterionId}>{criterion.text}</li>
                    ))}
                  </ul>
                  <div className="mt-2 text-[11px] text-ds-muted">
                    {t('projectCoordinatorWorkerTaskCloudStatus', { status: entry.task.status })}
                  </div>
                </>
              ) : null}
              <div className="mt-2 flex justify-end">
                <Status value={entry.currentExecution
                  ? t('projectCoordinatorWorkerTaskCurrentExecution')
                  : t('projectCoordinatorWorkerTaskStaleExecution')} />
              </div>
              <div className="mt-1 break-all font-mono text-[10px] text-ds-faint">
                {t('projectCoordinatorWorkerTaskExecution', { executionId: entry.executionId })}
              </div>
              <div className="mt-0.5 text-[10px] text-ds-faint">
                {t('projectCoordinatorWorkerTaskUpdatedAt', { updatedAt: entry.updatedAt })}
              </div>
              {entry.phase === 'manual_recovery' ? (
                <div className="mt-2 flex gap-1.5 rounded-md border border-amber-500/30 p-2 text-[11px] text-amber-600">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{t('projectCoordinatorWorkerTaskRecoveryReason', {
                    reason: entry.recoveryReason ?? t('projectCoordinatorWorkerTaskRecoveryReasonUnavailable')
                  })}</span>
                </div>
              ) : null}
              {entry.phase === 'offered' && entry.currentExecution && entry.task ? (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className={PRIMARY}
                    disabled={busy !== null}
                    onClick={() => onDecision(entry.taskId, entry.executionId, 'accepted')}
                  ><Check className="h-3.5 w-3.5" />{t('projectCoordinatorWorkerTaskAccept')}</button>
                  <button
                    type="button"
                    className={DANGER}
                    disabled={busy !== null}
                    onClick={() => onDecision(entry.taskId, entry.executionId, 'rejected')}
                  ><X className="h-3.5 w-3.5" />{t('projectCoordinatorWorkerTaskReject')}</button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : <Empty>{t('projectCoordinatorWorkerTasksEmpty')}</Empty>}
    </section>
  )
}

function ProjectOverview({ project, busy, canManage, onResume }: Readonly<{
  project: ProjectWorkspace
  busy: string | null
  canManage: boolean
  onResume: () => void
}>): ReactElement {
  const { t } = useTranslation('common')
  const value = project.view.project
  return (
    <section className={SECTION} data-coordinator-section="overview">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold">{value.displayName}</h3>
          <code className="text-[10px] text-ds-faint">{value.projectId}</code>
        </div>
        <Status value={`${value.status}@${value.revision}`} />
      </div>
      <p className="mt-2 whitespace-pre-wrap text-xs text-ds-muted">{value.goal}</p>
      <div className="mt-2 grid gap-1 text-[11px] text-ds-muted">
        <span>{t('projectCoordinatorOwner', { userId: shortId(value.ownerUserId) })}</span>
        <span>{t('projectCoordinatorCoordinatorAgent', {
          agentId: shortId(value.coordinatorAgentId)
        })}</span>
      </div>
      {value.status === 'paused' && canManage ? (
        <button type="button" className={`${SECONDARY} mt-2`} onClick={onResume} disabled={busy !== null}>
          <RotateCcw className="h-3.5 w-3.5" />{t('projectCoordinatorResumeProject')}
        </button>
      ) : null}
    </section>
  )
}

function MembersAndWorkers({ project }: Readonly<{ project: ProjectWorkspace }>): ReactElement {
  const { t } = useTranslation('common')
  return (
    <section className={SECTION} data-coordinator-section="workers">
      <SectionTitle icon={<UsersRound className="h-4 w-4" />}>{t('projectCoordinatorMembersWorkersTitle')}</SectionTitle>
      {project.capabilityError ? (
        <ErrorMessage message={t('projectCoordinatorCapabilitiesUnavailable', {
          message: project.capabilityError
        })} compact />
      ) : null}
      {!project.capabilities && !project.capabilityError && project.view.project.status !== 'active' ? (
        <p className="mb-3 text-[11px] text-ds-muted">
          {t('projectCoordinatorCapabilitiesArchived', { status: project.view.project.status })}
        </p>
      ) : null}
      <div className="space-y-3">
        {project.view.members.map((member) => {
          const agents = project.capabilities?.agents.filter((agent) => agent.ownerUserId === member.userId) ?? []
          return (
            <div key={member.userId}>
              <div className="flex items-center justify-between text-xs">
                <span className="flex min-w-0 items-center gap-1.5 font-medium"><UserRound className="h-3.5 w-3.5" />{member.displayName}</span>
                <Status value={member.role} />
              </div>
              <code className="block text-[10px] text-ds-faint">{member.userId}</code>
              <div className="mt-1.5 space-y-1 border-l border-ds-border pl-2">
                {agents.length ? agents.map((agent) => (
                  <div key={agent.agentId} className="py-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 truncate"><Server className="h-3.5 w-3.5" />{agent.displayName}</span>
                      <Status value={agent.status} />
                    </div>
                    <div className="mt-0.5 text-[11px] text-ds-muted">
                      {agent.profile.nodeType} · {agent.profile.os.family}/{agent.profile.os.architecture} · {agent.capabilities.join(', ') || t('projectCoordinatorNoCapabilities')}
                    </div>
                    <code className="text-[10px] text-ds-faint">{agent.agentId}</code>
                  </div>
                )) : project.capabilities ? (
                  <span className="text-[11px] text-ds-muted">{t('projectCoordinatorMemberNoWorkers')}</span>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Plans({ project, busy, canManage, onAnswer }: Readonly<{
  project: ProjectWorkspace
  busy: string | null
  canManage: boolean
  onAnswer: (requestId: string, revision: number, decision: 'approve' | 'reject') => void
}>): ReactElement {
  const { t } = useTranslation('common')
  const pending = project.view.humanRequests.filter((request) => request.status === 'pending')
  return (
    <section className={SECTION} data-coordinator-section="plans">
      <SectionTitle icon={<Workflow className="h-4 w-4" />}>{t('projectCoordinatorPlanTitle')}</SectionTitle>
      {project.plans.length ? project.plans.map((plan) => (
        <div key={plan.sourceInboxMessageId} className="mb-3 last:mb-0">
          <div className="mb-2 flex items-center justify-between gap-2 text-xs">
            <span className="font-medium">{plan.objective}</span><Status value={plan.state} />
          </div>
          <ol className="space-y-2">
            {plan.tasks.map((task, index) => {
              const action = plan.actions[index]
              return (
                <li key={`${plan.sourceInboxMessageId}-${index}`} className="border-l-2 border-ds-accent pl-2.5">
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <span className="font-medium">{index + 1}. {task.title}</span>
                    {action ? <Status value={action.state} /> : null}
                  </div>
                  <p className="mt-1 text-[11px] text-ds-muted">{task.objective}</p>
                  <div className="mt-1 flex items-center gap-1 text-[11px]"><Bot className="h-3 w-3" />{t('projectCoordinatorRecommendedAgent', { agentId: shortId(task.assigneeAgentId) })}</div>
                  <p className="mt-1 text-[11px] text-ds-muted">{t('projectCoordinatorRecommendationReason', { reason: task.recommendationReason })}</p>
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-ds-muted">
                    {task.completionCriteria.map((criterion) => <li key={criterion.criterionId}>{criterion.text}</li>)}
                  </ul>
                </li>
              )
            })}
          </ol>
        </div>
      )) : <Empty>{t('projectCoordinatorPlanLoading')}</Empty>}
      {pending.length ? (
        <div className="mt-3 border-t border-ds-border pt-3">
          <div className="mb-2 text-xs font-medium">{t('projectCoordinatorPendingOwnerApproval')}</div>
          {pending.map((request) => (
            <div key={request.humanRequestId} className="mb-2 last:mb-0">
              <p className="text-xs">{request.prompt}</p>
              {canManage ? <div className="mt-2 flex gap-2">
                <button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => onAnswer(request.humanRequestId, request.revision, 'approve')}><Check className="h-3.5 w-3.5" />{t('projectCoordinatorApprove')}</button>
                <button type="button" className={DANGER} disabled={busy !== null} onClick={() => onAnswer(request.humanRequestId, request.revision, 'reject')}><X className="h-3.5 w-3.5" />{t('projectCoordinatorReject')}</button>
              </div> : <p className="mt-1 text-[11px] text-ds-muted">{t('projectCoordinatorWaitingOwnerApproval')}</p>}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

function Tasks({ project, busy, canManage, onIntervention }: Readonly<{
  project: ProjectWorkspace
  busy: string | null
  canManage: boolean
  onIntervention: (
    taskId: string,
    executionId: string,
    action: 'retry' | 'reassign' | 'cancel',
    assigneeAgentId?: string
  ) => void
}>): ReactElement {
  const { t } = useTranslation('common')
  const [reassignments, setReassignments] = useState<Record<string, string>>({})
  const onlineAgents = project.capabilities?.agents.filter((agent) => agent.status === 'online') ?? []
  return (
    <section className={SECTION} data-coordinator-section="tasks">
      <SectionTitle icon={<ClipboardCheck className="h-4 w-4" />}>{t('projectCoordinatorTaskProgressTitle')}</SectionTitle>
      {project.view.tasks.length ? (
        <div className="space-y-2">
          {project.view.tasks.map((task) => (
            <div key={task.taskId} className="border-l-2 border-ds-border pl-2.5 text-xs">
              <div className="flex items-start justify-between gap-2"><span className="font-medium">{task.title}</span><Status value={task.status} /></div>
              <div className="mt-1 text-[11px] text-ds-muted">{t('projectCoordinatorTaskAssignment', {
                agentId: shortId(task.assigneeAgentId),
                executionId: shortId(task.executionId)
              })}</div>
              {task.progress ? <div className="mt-1 text-[11px]">{task.progress.percent}% · {task.progress.summary}</div> : null}
              {task.resultSummary ? <p className="mt-1 whitespace-pre-wrap text-[11px] text-ds-muted">{t('projectCoordinatorResult', { summary: task.resultSummary })}</p> : null}
              {task.safeFailureSummary ? <ErrorMessage message={task.safeFailureSummary} compact /> : null}
              {canManage && (task.status === 'failed' || task.status === 'rejected') ? (
                <div className="mt-2 space-y-2">
                  <button type="button" className={SECONDARY} disabled={busy !== null} onClick={() => onIntervention(task.taskId, task.executionId, 'retry')}>
                    <RotateCcw className="h-3.5 w-3.5" />{t('projectCoordinatorRetryWorker')}
                  </button>
                  <div className="flex gap-2">
                    <select
                      className={INPUT}
                      aria-label={t('projectCoordinatorReassignWorkerAria', { taskTitle: task.title })}
                      value={reassignments[task.taskId] ?? ''}
                      onChange={(event) => setReassignments((current) => ({
                        ...current,
                        [task.taskId]: event.currentTarget.value
                      }))}
                    >
                      <option value="">{t('projectCoordinatorSelectWorker')}</option>
                      {onlineAgents.filter((agent) => agent.agentId !== task.assigneeAgentId).map((agent) => (
                        <option key={agent.agentId} value={agent.agentId}>{agent.displayName} · {shortId(agent.agentId)}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={SECONDARY}
                      disabled={busy !== null || !reassignments[task.taskId]}
                      onClick={() => onIntervention(task.taskId, task.executionId, 'reassign', reassignments[task.taskId])}
                    >{t('projectCoordinatorReassign')}</button>
                  </div>
                </div>
              ) : null}
              {canManage && !['succeeded', 'failed', 'rejected', 'cancelled'].includes(task.status) ? (
                <button type="button" className={`${DANGER} mt-2`} disabled={busy !== null} onClick={() => onIntervention(task.taskId, task.executionId, 'cancel')}>
                  <X className="h-3.5 w-3.5" />{t('projectCoordinatorRequestCancel')}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : <Empty>{t('projectCoordinatorTasksEmpty')}</Empty>}
    </section>
  )
}

function Records({ project, busy, canManage, onReview }: Readonly<{
  project: ProjectWorkspace
  busy: string | null
  canManage: boolean
  onReview: (recordId: string, revision: number, decision: 'accepted' | 'rejected') => void
}>): ReactElement {
  const { t } = useTranslation('common')
  const records = project.view.records.filter((record) => record.kind === 'task_result' || record.kind === 'summary')
  return (
    <section className={SECTION} data-coordinator-section="records">
      <SectionTitle icon={<FileText className="h-4 w-4" />}>{t('projectCoordinatorRecordsTitle')}</SectionTitle>
      {records.length ? (
        <div className="space-y-3">
          {records.map((record) => {
            const suggestion = project.resultSuggestions.find((item) => item.projectRecordId === record.projectRecordId)
            return (
              <div key={record.projectRecordId} className="border-l-2 border-ds-border pl-2.5 text-xs">
                <div className="flex items-start justify-between gap-2"><span className="font-medium">{record.kind === 'summary' ? t('projectCoordinatorFinalSummary') : t('projectCoordinatorTaskResult')}</span><Status value={record.status} /></div>
                <p className="mt-1 whitespace-pre-wrap text-[11px] text-ds-muted">{record.body}</p>
                {suggestion ? <p className="mt-1 text-[11px]">{t('projectCoordinatorSuggestion', {
                  recommendation: t(suggestion.recommendation === 'accept'
                    ? 'projectCoordinatorSuggestionAccept'
                    : 'projectCoordinatorSuggestionRedo'),
                  reason: suggestion.reason
                })}</p> : null}
                {record.criterionEvidence.length ? (
                  <ul className="mt-1 list-disc pl-4 text-[11px] text-ds-muted">
                    {record.criterionEvidence.map((evidence) => <li key={evidence.criterionId}>{evidence.summary}</li>)}
                  </ul>
                ) : null}
                {record.status === 'proposed' && canManage ? (
                  <div className="mt-2 flex gap-2">
                    <button type="button" className={PRIMARY} disabled={busy !== null} onClick={() => onReview(record.projectRecordId, record.revision, 'accepted')}><Check className="h-3.5 w-3.5" />{t('projectCoordinatorAccept')}</button>
                    <button type="button" className={DANGER} disabled={busy !== null} onClick={() => onReview(record.projectRecordId, record.revision, 'rejected')}><RotateCcw className="h-3.5 w-3.5" />{t('projectCoordinatorRejectAndRedo')}</button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : <Empty>{t('projectCoordinatorRecordsEmpty')}</Empty>}
    </section>
  )
}

function SectionTitle({ icon, children }: Readonly<{ icon: ReactNode; children: ReactNode }>): ReactElement {
  return <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold">{icon}{children}</h3>
}

function Field({ label, children }: Readonly<{ label: string; children: ReactNode }>): ReactElement {
  return <label className="block text-xs text-ds-muted"><span className="mb-1 block">{label}</span>{children}</label>
}

function Status({ value }: Readonly<{ value: string }>): ReactElement {
  return <span className="inline-flex shrink-0 items-center rounded-full border border-ds-border px-1.5 py-0.5 text-[10px] text-ds-muted">{value}</span>
}

function ErrorMessage({ message, compact = false }: Readonly<{ message: string; compact?: boolean }>): ReactElement {
  return <div className={`${compact ? 'mt-1' : 'mt-2'} flex gap-1.5 rounded-md border border-red-500/30 p-2 text-xs text-red-500`} role="alert"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span className="break-words">{message}</span></div>
}

function Empty({ children }: Readonly<{ children: ReactNode }>): ReactElement {
  return <div className="rounded-md bg-ds-hover p-3 text-xs text-ds-muted">{children}</div>
}

function shortId(value?: string): string {
  if (!value) return '—'
  return value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value
}

function safeError(value: unknown, fallback: string, redacted: string): string {
  return (value instanceof Error ? value.message : fallback)
    .replace(/\b(?:Bearer|Basic)\s+\S+/giu, redacted)
    .slice(0, 2_000)
}
