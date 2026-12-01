import type { EngineInterface, PluginOptions } from 'claude-code'

import type { Check, CheckState, ListEntry, MergeMethod, MRRef, MRView } from '../types'
import { parseLink } from './links'
import { githubGraphQL, githubRest } from './transport'

// REST only for reading and merging: GraphQL is refused in Claude's cloud sessions.

type Pull = {
  number: number
  node_id: string
  title: string
  html_url: string
  state: 'open' | 'closed'
  merged: boolean
  draft: boolean
  updated_at: string
  user: { login: string } | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  base: { ref: string; repo: { full_name: string } }
  mergeable: boolean | null
  mergeable_state: string
  auto_merge: unknown
}

type Repo = {
  allow_merge_commit?: boolean
  allow_squash_merge?: boolean
  allow_rebase_merge?: boolean
  allow_auto_merge?: boolean
}

type CheckRuns = {
  check_runs: { id: number; name: string; status: string; conclusion: string | null; html_url: string | null }[]
}

type Statuses = { statuses: { context: string; state: string; target_url: string | null }[] }

type Review = { user: { login: string } | null; state: string; submitted_at?: string }

type Search = { items: { pull_request?: { url: string } }[] }

const checkRunState = (status: string, conclusion: string | null): CheckState => {
  if (status !== 'completed') {
    return status === 'in_progress' ? 'running' : 'pending'
  }
  switch (conclusion) {
    case 'success':
    case 'neutral':
      return 'success'
    case 'skipped':
      return 'skipped'
    case 'cancelled':
    case 'stale':
      return 'canceled'
    default:
      return 'failed'
  }
}

const statusState = (state: string): CheckState => {
  switch (state) {
    case 'success':
      return 'success'
    case 'failure':
    case 'error':
      return 'failed'
    case 'pending':
      return 'running'
    default:
      return 'none'
  }
}

/** The whole CI in one state: red wins, then running, then green. */
export const overall = (checks: Check[]): CheckState => {
  const states = checks.map(check => check.state)
  if (states.length === 0) {
    return 'none'
  }
  if (states.includes('failed')) {
    return 'failed'
  }
  if (states.includes('running')) {
    return 'running'
  }
  if (states.includes('pending')) {
    return 'pending'
  }
  if (states.includes('success')) {
    return 'success'
  }

  return states.includes('canceled') ? 'canceled' : 'skipped'
}

const blockerOf = (pull: Pull, ci: CheckState, approved: boolean): string | undefined => {
  if (pull.merged) {
    return 'Déjà mergée'
  }
  if (pull.state === 'closed') {
    return 'Fermée'
  }
  if (pull.draft) {
    return 'Brouillon'
  }
  if (pull.mergeable === false) {
    return 'Conflits à résoudre'
  }
  switch (pull.mergeable_state) {
    case 'clean':
    case 'has_hooks':
      return undefined
    case 'unstable':
      return ci === 'failed' ? 'Des checks non requis échouent' : undefined
    case 'behind':
      return 'Branche en retard sur la base'
    case 'dirty':
      return 'Conflits à résoudre'
    case 'blocked':
      if (ci === 'running' || ci === 'pending') {
        return 'CI en cours'
      }
      if (ci === 'failed') {
        return 'CI en échec'
      }
      return approved ? 'Bloquée par les règles de la branche' : 'Revue requise'
    default:
      return 'GitHub calcule encore la mergeabilité'
  }
}

const methodsOf = (repo: Repo | null): MergeMethod[] => {
  if (!repo) {
    return ['merge', 'squash', 'rebase']
  }
  const methods: MergeMethod[] = []
  if (repo.allow_merge_commit !== false) {
    methods.push('merge')
  }
  if (repo.allow_squash_merge !== false) {
    methods.push('squash')
  }
  if (repo.allow_rebase_merge !== false) {
    methods.push('rebase')
  }

  return methods.length > 0 ? methods : ['merge']
}

const approvalsOf = (reviews: Review[]): { text: string; approved: boolean; changes: boolean } => {
  const latest = new Map<string, string>()
  for (const review of reviews) {
    if (review.user && review.state !== 'COMMENTED' && review.state !== 'PENDING') {
      latest.set(review.user.login, review.state)
    }
  }
  const approvers = [...latest].filter(([, state]) => state === 'APPROVED').map(([login]) => login)
  const blockers = [...latest].filter(([, state]) => state === 'CHANGES_REQUESTED').map(([login]) => login)
  if (blockers.length > 0) {
    return { text: `Modifications demandées (${blockers.join(', ')})`, approved: false, changes: true }
  }
  if (approvers.length > 0) {
    return { text: `Approuvée (${approvers.join(', ')})`, approved: true, changes: false }
  }

  return { text: 'Pas encore approuvée', approved: false, changes: false }
}

const refOf = (pull: Pull, host: string): MRRef => {
  const [owner, name] = pull.base.repo.full_name.split('/')

  return { provider: 'github', host, project: `${owner}/${name}`, number: pull.number, url: pull.html_url }
}

async function get<T>($: EngineInterface, options: PluginOptions, host: string, path: string): Promise<T> {
  return (await githubRest($, options, host, 'GET', path)) as T
}

async function checksOf($: EngineInterface, options: PluginOptions, host: string, project: string, sha: string): Promise<Check[]> {
  const [runs, statuses] = await Promise.all([
    get<CheckRuns>($, options, host, `/repos/${project}/commits/${sha}/check-runs?per_page=100`).catch(() => ({ check_runs: [] })),
    get<Statuses>($, options, host, `/repos/${project}/commits/${sha}/status`).catch(() => ({ statuses: [] })),
  ])
  const fromRuns: Check[] = runs.check_runs.map(run => ({
    name: run.name,
    state: checkRunState(run.status, run.conclusion),
    url: run.html_url ?? undefined,
  }))
  const fromStatuses: Check[] = statuses.statuses.map(status => ({
    name: status.context,
    state: statusState(status.state),
    url: status.target_url ?? undefined,
  }))

  return [...fromRuns, ...fromStatuses]
}

export async function fetchGitHub($: EngineInterface, options: PluginOptions, ref: MRRef): Promise<MRView> {
  const base = `/repos/${ref.project}`
  const pull = await get<Pull>($, options, ref.host, `${base}/pulls/${ref.number}`)
  const [repo, reviews, checks] = await Promise.all([
    get<Repo>($, options, ref.host, base).catch(() => null),
    get<Review[]>($, options, ref.host, `${base}/pulls/${ref.number}/reviews?per_page=100`).catch(() => []),
    checksOf($, options, ref.host, ref.project, pull.head.sha),
  ])
  const ci = overall(checks)
  const approvals = approvalsOf(reviews)
  const blocker = approvals.changes && pull.mergeable_state === 'blocked' ? 'Modifications demandées' : blockerOf(pull, ci, approvals.approved)
  const autoMergeOn = pull.auto_merge !== null && pull.auto_merge !== undefined
  const isOpen = pull.state === 'open' && !pull.merged
  const fixable = isOpen && !pull.draft && pull.mergeable !== false && pull.mergeable_state !== 'dirty'

  return {
    ref: refOf(pull, ref.host),
    title: pull.title,
    author: pull.user?.login ?? '?',
    state: pull.merged ? 'merged' : pull.state === 'open' ? 'open' : 'closed',
    isDraft: pull.draft,
    sourceBranch: pull.head.ref,
    targetBranch: pull.base.ref,
    ci,
    checks,
    approvals: approvals.text,
    approved: approvals.approved,
    mergeable: blocker === undefined,
    blocker,
    canAutoMerge: blocker !== undefined && fixable && !autoMergeOn && repo?.allow_auto_merge !== false,
    autoMergeOn,
    methods: methodsOf(repo),
    nodeId: pull.node_id,
    canDeleteBranch: pull.head.repo?.full_name === pull.base.repo.full_name,
    loadedAt: await $.clock.now(),
  }
}

export async function listGitHub($: EngineInterface, options: PluginOptions, host: string): Promise<ListEntry[]> {
  const base = 'is:pr+is:open+archived:false'
  const roles = [
    ['review-requested:@me', 'à relire'],
    ['author:@me', 'à moi'],
    ['assignee:@me', 'assignée'],
  ] as const
  const searches = await Promise.all(
    roles.map(([filter]) => get<Search>($, options, host, `/search/issues?q=${base}+${filter}&per_page=30`)),
  )
  const rolesByUrl = new Map<string, string[]>()
  searches.forEach((search, index) => {
    for (const item of search.items) {
      const url = item.pull_request?.url
      if (url) {
        rolesByUrl.set(url, [...(rolesByUrl.get(url) ?? []), roles[index]?.[1] ?? ''])
      }
    }
  })
  const entries = await Promise.all(
    [...rolesByUrl].map(async ([apiUrl, itemRoles]): Promise<ListEntry | null> => {
      const path = apiUrl.replace(/^https?:\/\/[^/]+(\/api\/v3)?/, '')
      const pull = await get<Pull>($, options, host, path).catch(() => null)
      if (!pull) {
        return null
      }
      const blocker = blockerOf(pull, 'none', false)

      return {
        ref: parseLink(pull.html_url, [host]) ?? refOf(pull, host),
        title: pull.title,
        ci: 'none',
        mergeable: blocker === undefined,
        blocker: pull.mergeable_state === 'blocked' ? 'Checks ou revue requis' : blocker,
        roles: itemRoles,
        updatedAt: pull.updated_at,
      }
    }),
  )

  return entries.filter((entry): entry is ListEntry => entry !== null)
}

export async function mergeGitHub(
  $: EngineInterface,
  options: PluginOptions,
  view: MRView,
  method: MergeMethod,
  deleteBranch: boolean,
): Promise<void> {
  const base = `/repos/${view.ref.project}`
  await githubRest($, options, view.ref.host, 'PUT', `${base}/pulls/${view.ref.number}/merge`, { merge_method: method })
  if (deleteBranch && view.canDeleteBranch && view.sourceBranch) {
    const branch = view.sourceBranch.split('/').map(encodeURIComponent).join('/')
    // The repository may already delete merged branches: a refusal here is fine.
    await githubRest($, options, view.ref.host, 'DELETE', `${base}/git/refs/heads/${branch}`).catch(() => undefined)
  }
}

const AUTO_ON = `mutation($id: ID!, $method: PullRequestMergeMethod!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { clientMutationId }
}`

const AUTO_OFF = `mutation($id: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId }
}`

/**
 * Auto-merge has no public REST route: GraphQL where it is allowed (a session on
 * the person's computer), else the route Claude's cloud sessions offer instead.
 */
export async function autoMergeGitHub(
  $: EngineInterface,
  options: PluginOptions,
  view: MRView,
  method: MergeMethod | null,
): Promise<void> {
  try {
    if (method === null) {
      await githubGraphQL($, options, view.ref.host, AUTO_OFF, { id: view.nodeId })
    } else {
      await githubGraphQL($, options, view.ref.host, AUTO_ON, { id: view.nodeId, method: method.toUpperCase() })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!message.includes('not available from Claude Code sessions')) {
      throw error
    }
    const path = `/repos/${view.ref.project}/pulls/${view.ref.number}/ccr/auto_merge`
    if (method === null) {
      await githubRest($, options, view.ref.host, 'DELETE', path)
    } else {
      await githubRest($, options, view.ref.host, 'PUT', path, { merge_method: method })
    }
  }
}

export async function approveGitHub($: EngineInterface, options: PluginOptions, view: MRView): Promise<void> {
  await githubRest($, options, view.ref.host, 'POST', `/repos/${view.ref.project}/pulls/${view.ref.number}/reviews`, {
    event: 'APPROVE',
  })
}
