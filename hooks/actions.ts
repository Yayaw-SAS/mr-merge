import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions } from 'claude-code'

import type { ListEntry, MergeMethod, MRRef, MRView, Notice } from '../types'
import { approveGitHub, autoMergeGitHub, fetchGitHub, listGitHub, mergeGitHub } from './github'
import { approveGitLab, autoMergeGitLab, fetchGitLab, listGitLab, mergeGitLab } from './gitlab'
import { hostList, refLabel, sameRef } from './links'


export const PANE = 'mr'
export const PANE_TITLE = 'Merge requests'

export const current = atom({ plugin: 'mr-merge', key: 'current' } as const, null, { shape: 'v1' })
export const view = atom({ plugin: 'mr-merge', key: 'view' } as const, null, { shape: 'v1' })
export const list = atom({ plugin: 'mr-merge', key: 'list' } as const, [], { shape: 'v1' })
export const listErrors = atom({ plugin: 'mr-merge', key: 'listErrors' } as const, [], { shape: 'v1' })
export const loading = atom({ plugin: 'mr-merge', key: 'loading' } as const, false, { shape: 'v1' })
export const busy = atom({ plugin: 'mr-merge', key: 'busy' } as const, null, { shape: 'v1' })
export const notice = atom({ plugin: 'mr-merge', key: 'notice' } as const, null, { shape: 'v1' })
export const method = atom({ plugin: 'mr-merge', key: 'method' } as const, null, { shape: 'v1' })
export const screen = atom({ plugin: 'mr-merge', key: 'screen' } as const, 'list', { shape: 'v1' })

export function githubHosts(options: PluginOptions): string[] {
  const hosts = hostList(options.githubHosts)

  return hosts.length > 0 ? hosts : ['github.com']
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

async function say($: EngineInterface, options: PluginOptions, text: string, tone: Notice['tone']): Promise<void> {
  await update($, notice, () => ({ text, tone }))
  $.ui.toast(text)
}

function fetchView($: EngineInterface, options: PluginOptions, ref: MRRef): Promise<MRView> {
  return ref.provider === 'github' ? fetchGitHub($, options, ref) : fetchGitLab($, options, ref)
}

/** The method the buttons use: the one picked in the pane, else the setting, else the first the project allows. */
export function methodFor($: EngineInterface, options: PluginOptions, mr: MRView, picked: MergeMethod | null): MergeMethod {
  const preferred = picked ?? (options.mergeMethod as MergeMethod | undefined) ?? 'merge'

  return mr.methods.includes(preferred) ? preferred : (mr.methods[0] ?? 'merge')
}

export async function loadView($: EngineInterface, options: PluginOptions, ref: MRRef, { quiet = false } = {}): Promise<MRView | null> {
  if (!quiet) {
    await update($, loading, () => true)
  }
  try {
    const loaded = await fetchView($, options, ref)
    // Only keep it if the pane still shows this merge request.
    if (sameRef(await read($, current), ref)) {
      await update($, view, () => loaded)
    }

    return loaded
  } catch (error) {
    if (!quiet) {
      await say($, options, errorText(error), 'error')
    }

    return null
  } finally {
    if (!quiet) {
      await update($, loading, () => false)
    }
  }
}

export async function showRef($: EngineInterface, options: PluginOptions, ref: MRRef): Promise<void> {
  const shown = await read($, current)
  if (!sameRef(shown, ref)) {
    await update($, view, () => null)
  }
  await update($, current, () => ref)
  await update($, screen, () => 'detail')
  await update($, notice, () => null)
  await $.ui.open({ id: PANE, title: PANE_TITLE })
  await loadView($, options, ref)
}

export async function showList($: EngineInterface, options: PluginOptions): Promise<void> {
  await update($, screen, () => 'list')
  await update($, notice, () => null)
  await $.ui.open({ id: PANE, title: PANE_TITLE })
  await refreshList($, options)
}

export async function refreshList($: EngineInterface, options: PluginOptions): Promise<void> {
  await update($, loading, () => true)
  const jobs: Promise<ListEntry[]>[] = []
  const labels: string[] = []
  for (const host of githubHosts(options)) {
    jobs.push(listGitHub($, options, host))
    labels.push(`GitHub ${host}`)
  }
  const gitlabHosts = hostList(options.gitlabHosts)
  for (const host of gitlabHosts.length > 0 ? gitlabHosts : [undefined]) {
    jobs.push(listGitLab($, options, host))
    labels.push(`GitLab ${host ?? ''}`.trim())
  }
  const results = await Promise.allSettled(jobs)
  const entries: ListEntry[] = []
  const errors: string[] = []
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      entries.push(...result.value)
    } else {
      errors.push(`${labels[index]} : ${errorText(result.reason)}`)
    }
  })
  entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  await update($, list, () => entries)
  await update($, listErrors, () => errors)
  await update($, loading, () => false)
}

type Action = 'merge' | 'auto' | 'cancel-auto' | 'approve'

const DONE: Record<Action, string> = {
  merge: 'mergée',
  auto: 'sera mergée dès que la CI est verte',
  'cancel-auto': 'auto-merge annulé',
  approve: 'approuvée',
}

async function runAction($: EngineInterface, options: PluginOptions, mr: MRView, action: Action, chosen: MergeMethod): Promise<void> {
  const deleteBranch = options.deleteBranch !== false
  const isGitHub = mr.ref.provider === 'github'
  switch (action) {
    case 'merge':
      await (isGitHub ? mergeGitHub($, options, mr, chosen, deleteBranch) : mergeGitLab($, options, mr, chosen, deleteBranch))
      return
    case 'auto':
      await (isGitHub ? autoMergeGitHub($, options, mr, chosen) : autoMergeGitLab($, options, mr, chosen, deleteBranch))
      return
    case 'cancel-auto':
      await (isGitHub ? autoMergeGitHub($, options, mr, null) : autoMergeGitLab($, options, mr, null, deleteBranch))
      return
    case 'approve':
      await (isGitHub ? approveGitHub($, options, mr) : approveGitLab($, options, mr))
      return
    default:
      throw new Error(`Action inconnue : ${String(action)}`)
  }
}

/** Runs one action on the merge request, then reloads it. */
export async function act($: EngineInterface, options: PluginOptions, mr: MRView, action: Action): Promise<boolean> {
  if ((await read($, busy)) !== null) {
    return false
  }
  const chosen = methodFor($, options, mr, await read($, method))
  await update($, busy, () => action)
  try {
    await runAction($, options, mr, action, chosen)
    await say($, options, `${refLabel(mr.ref)} ${DONE[action]}`, 'ok')

    return true
  } catch (error) {
    await say($, options, `${refLabel(mr.ref)} : ${errorText(error)}`, 'error')

    return false
  } finally {
    await update($, busy, () => null)
    if (sameRef(await read($, current), mr.ref)) {
      await loadView($, options, mr.ref, { quiet: true })
    }
  }
}

/** Merges straight from a link: now when green, else when it turns green. */
export async function mergeFromLink($: EngineInterface, options: PluginOptions, ref: MRRef, mode: 'now' | 'auto'): Promise<void> {
  let mr: MRView
  try {
    mr = await fetchView($, options, ref)
  } catch (error) {
    await say($, options, `${refLabel(ref)} : ${errorText(error)}`, 'error')
    return
  }
  if (mode === 'now' && !mr.mergeable) {
    const hint = mr.canAutoMerge ? ' Utilise « Merger quand c’est vert ».' : ''
    await say($, options, `${refLabel(ref)} pas mergeable : ${mr.blocker ?? 'état inconnu'}.${hint}`, 'error')
    return
  }
  if (mode === 'auto' && mr.mergeable) {
    await act($, options, mr, 'merge')
    return
  }
  if (mode === 'auto' && !mr.canAutoMerge) {
    await say($, options, `${refLabel(ref)} : auto-merge impossible (${mr.blocker ?? 'état inconnu'}).`, 'error')
    return
  }
  await act($, options, mr, mode === 'now' ? 'merge' : 'auto')
}

/** Reloads the shown merge request while its CI runs, so the pane turns green by itself. */
export async function poll($: EngineInterface, options: PluginOptions): Promise<void> {
  const panes = await $.ui.panes()
  if (!panes.some(pane => pane.id === PANE)) {
    return
  }
  if ((await read($, screen)) !== 'detail' || (await read($, busy)) !== null) {
    return
  }
  const shown = await read($, view)
  const ref = await read($, current)
  if (!shown || !ref || shown.state !== 'open') {
    return
  }
  const waiting = shown.ci === 'running' || shown.ci === 'pending' || shown.autoMergeOn || shown.blocker?.includes('calcule') || shown.blocker?.includes('vérifie')
  if (waiting) {
    await loadView($, options, ref, { quiet: true })
  }
}

export async function pickMethod($: EngineInterface, each: MergeMethod): Promise<void> {
  await update($, method, () => each)
}

export async function shownView($: EngineInterface): Promise<MRView | null> {
  return await read($, view)
}

/** Everything the pane draws, read in one go so a write to any of it redraws the pane. */
export async function paneState($: EngineInterface): Promise<{
  screen: 'detail' | 'list'
  view: MRView | null
  ref: MRRef | null
  loading: boolean
  running: string | null
  picked: MergeMethod | null
  message: Notice | null
  entries: ListEntry[]
  errors: string[]
}> {
  const [shownScreen, shown, ref, isLoading, running, picked, message, entries, errors] = await Promise.all([
    read($, screen),
    read($, view),
    read($, current),
    read($, loading),
    read($, busy),
    read($, method),
    read($, notice),
    read($, list),
    read($, listErrors),
  ])

  return { screen: shownScreen, view: shown, ref, loading: isLoading, running, picked, message, entries, errors }
}
