import type { Check, CheckState, ListEntry, MergeMethod, MRRef, MRView } from '../types'
import type { EngineInterface, PluginOptions } from 'claude-code'

import { encodeProject, gitlab } from './transport'
import { parseLink } from './links'

type MergeRequest = {
  iid: number
  project_id: number
  title: string
  web_url: string
  state: 'opened' | 'merged' | 'closed' | 'locked'
  draft?: boolean
  work_in_progress?: boolean
  detailed_merge_status?: string
  author?: { username: string }
  updated_at?: string
  source_branch?: string
  target_branch?: string
  source_project_id?: number
  target_project_id?: number
  merge_when_pipeline_succeeds?: boolean
  head_pipeline?: { id: number; status: string } | null
}

type Approvals = {
  approved?: boolean
  approvals_left?: number
  approved_by?: { user: { username: string } }[]
}

type Job = { id: number; name: string; stage: string; status: string; web_url?: string }

const ciState = (status: string | undefined): CheckState => {
  switch (status) {
    case 'success':
      return 'success'
    case 'failed':
      return 'failed'
    case 'running':
      return 'running'
    case 'pending':
    case 'created':
    case 'waiting_for_resource':
    case 'preparing':
    case 'scheduled':
    case 'waiting_for_callback':
      return 'pending'
    case 'canceled':
    case 'canceling':
      return 'canceled'
    case 'skipped':
    case 'manual':
      return 'skipped'
    default:
      return 'none'
  }
}

const REASONS: Record<string, string> = {
  ci_still_running: 'CI en cours',
  ci_must_pass: 'La CI doit passer',
  not_approved: 'Approbation requise',
  conflict: 'Conflits à résoudre',
  draft_status: 'Brouillon',
  discussions_not_resolved: 'Discussions non résolues',
  need_rebase: 'Rebase nécessaire',
  blocked_status: 'Bloquée par une autre MR',
  not_open: 'MR fermée',
  requested_changes: 'Modifications demandées',
  jira_association_missing: 'Ticket Jira manquant',
  external_status_checks: 'Vérifications externes en attente',
  security_policy_violations: 'Politique de sécurité non respectée',
  merge_request_blocked: 'Bloquée par une autre MR',
  checking: 'GitLab vérifie encore la MR',
  unchecked: 'GitLab vérifie encore la MR',
  preparing: 'GitLab vérifie encore la MR',
  approvals_syncing: 'GitLab vérifie encore la MR',
}

const blockerOf = (mr: MergeRequest): string | undefined => {
  if (mr.state === 'merged') {
    return 'Déjà mergée'
  }
  if (mr.state !== 'opened') {
    return 'MR fermée'
  }
  const status = mr.detailed_merge_status ?? 'unchecked'
  if (status === 'mergeable') {
    return undefined
  }

  return REASONS[status] ?? status.replaceAll('_', ' ')
}

const approvalsText = (approvals: Approvals | null): { text: string; approved: boolean } => {
  if (!approvals) {
    return { text: 'Approbations inconnues', approved: false }
  }
  const names = (approvals.approved_by ?? []).map(entry => entry.user.username)
  const who = names.length > 0 ? ` (${names.join(', ')})` : ''
  const left = approvals.approvals_left ?? 0
  if (left > 0) {
    return { text: `${left} approbation${left > 1 ? 's' : ''} manquante${left > 1 ? 's' : ''}${who}`, approved: false }
  }
  if (names.length > 0) {
    return { text: `Approuvée${who}`, approved: true }
  }

  return { text: 'Pas d’approbation requise', approved: false }
}

const refOf = (mr: MergeRequest): MRRef => {
  const ref = parseLink(mr.web_url, [])
  if (!ref) {
    throw new Error(`Lien de MR inattendu : ${mr.web_url}`)
  }

  return ref
}

const mrPath = (projectId: number, iid: number): string => `projects/${projectId}/merge_requests/${iid}`

export async function fetchGitLab($: EngineInterface, options: PluginOptions, ref: MRRef): Promise<MRView> {
  const mr = (await gitlab(
    $,
    options,
    ref.host,
    'GET',
    `projects/${encodeProject(ref.project)}/merge_requests/${ref.number}`,
  )) as MergeRequest
  const path = mrPath(mr.project_id, mr.iid)
  const [approvals, jobs] = await Promise.all([
    (gitlab($, options, ref.host, 'GET', `${path}/approvals`) as Promise<Approvals>).catch(() => null),
    mr.head_pipeline
      ? (gitlab($, options, ref.host, 'GET', `projects/${mr.project_id}/pipelines/${mr.head_pipeline.id}/jobs?per_page=100`) as Promise<Job[]>).catch(() => [])
      : Promise.resolve([] as Job[]),
  ])
  const checks: Check[] = [...jobs]
    .sort((a, b) => a.id - b.id)
    .map(job => ({ name: job.name, group: job.stage, state: ciState(job.status), url: job.web_url }))
  const status = mr.detailed_merge_status ?? ''
  const autoMergeOn = mr.merge_when_pipeline_succeeds ?? false
  const blocker = blockerOf(mr)
  const { text, approved } = approvalsText(approvals)

  return {
    ref: refOf(mr),
    title: mr.title,
    author: mr.author?.username ?? '?',
    state: mr.state === 'merged' ? 'merged' : mr.state === 'opened' ? 'open' : 'closed',
    isDraft: mr.draft ?? mr.work_in_progress ?? false,
    sourceBranch: mr.source_branch ?? '',
    targetBranch: mr.target_branch ?? '',
    ci: ciState(mr.head_pipeline?.status),
    checks,
    approvals: text,
    approved,
    mergeable: blocker === undefined,
    blocker,
    canAutoMerge: ['ci_still_running', 'ci_must_pass'].includes(status) && !autoMergeOn,
    autoMergeOn,
    methods: ['merge', 'squash'],
    projectId: mr.project_id,
    canDeleteBranch: mr.source_project_id === mr.target_project_id,
    loadedAt: await $.clock.now(),
  }
}

export async function listGitLab($: EngineInterface, options: PluginOptions, host: string | undefined): Promise<ListEntry[]> {
  const user = (await gitlab($, options, host, 'GET', 'user')) as { id: number }
  const open = 'merge_requests?state=opened&per_page=30'
  const groups = await Promise.all([
    gitlab($, options, host, 'GET', `${open}&scope=all&reviewer_id=${user.id}`) as Promise<MergeRequest[]>,
    gitlab($, options, host, 'GET', `${open}&scope=created_by_me`) as Promise<MergeRequest[]>,
    gitlab($, options, host, 'GET', `${open}&scope=assigned_to_me`) as Promise<MergeRequest[]>,
  ])
  const roleNames = ['à relire', 'à moi', 'assignée']
  const byUrl = new Map<string, ListEntry>()
  groups.forEach((list, index) => {
    for (const mr of list) {
      const blocker = blockerOf(mr)
      const entry = byUrl.get(mr.web_url) ?? {
        ref: refOf(mr),
        title: mr.title,
        // The list endpoint has no pipeline: the detail view loads it.
        ci: 'none' as CheckState,
        mergeable: blocker === undefined,
        blocker,
        roles: [],
        updatedAt: mr.updated_at ?? '',
      }
      entry.roles = [...entry.roles, roleNames[index] ?? '']
      byUrl.set(mr.web_url, entry)
    }
  })

  return [...byUrl.values()]
}

const projectIdOf = (view: MRView): number => {
  if (view.projectId === undefined) {
    throw new Error('Projet GitLab inconnu, rafraîchis la MR')
  }

  return view.projectId
}

export async function mergeGitLab(
  $: EngineInterface, options: PluginOptions,
  view: MRView,
  method: MergeMethod,
  deleteBranch: boolean,
): Promise<void> {
  await gitlab($, options, view.ref.host, 'PUT', `${mrPath(projectIdOf(view), view.ref.number)}/merge`, {
    squash: method === 'squash',
    should_remove_source_branch: deleteBranch && view.canDeleteBranch,
  })
}

export async function autoMergeGitLab(
  $: EngineInterface, options: PluginOptions,
  view: MRView,
  method: MergeMethod | null,
  deleteBranch: boolean,
): Promise<void> {
  const path = mrPath(projectIdOf(view), view.ref.number)
  if (method === null) {
    await gitlab($, options, view.ref.host, 'POST', `${path}/cancel_merge_when_pipeline_succeeds`)

    return
  }
  await gitlab($, options, view.ref.host, 'PUT', `${path}/merge`, {
    squash: method === 'squash',
    should_remove_source_branch: deleteBranch && view.canDeleteBranch,
    merge_when_pipeline_succeeds: true,
    auto_merge: true,
  })
}

export async function approveGitLab($: EngineInterface, options: PluginOptions, view: MRView): Promise<void> {
  await gitlab($, options, view.ref.host, 'POST', `${mrPath(projectIdOf(view), view.ref.number)}/approve`)
}
