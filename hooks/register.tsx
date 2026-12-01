import type { ElementTable, EngineInterface, PluginOptions, Register } from 'claude-code'

import type { Check, CheckState, ListEntry, MergeMethod, MRView, Notice } from '../types'
import {
  act,
  githubHosts,
  loadView,
  mergeFromLink,
  methodFor,
  PANE,
  paneState,
  pickMethod,
  poll,
  refreshList,
  showList,
  showRef,
  shownView,
} from './actions'
import { findLink, parseLink, refLabel } from './links'

const POLL_MS = 15_000

const ICONS: Record<CheckState, string> = {
  success: '✓',
  failed: '✗',
  running: '●',
  pending: '○',
  canceled: '⊘',
  skipped: '–',
  none: '·',
}

const COLORS: Record<CheckState, string | undefined> = {
  success: 'success',
  failed: 'error',
  running: 'warning',
  pending: 'warning',
  canceled: 'inactive',
  skipped: 'inactive',
  none: undefined,
}

const CI_LABELS: Record<CheckState, string> = {
  success: 'CI verte',
  failed: 'CI en échec',
  running: 'CI en cours',
  pending: 'CI en attente',
  canceled: 'CI annulée',
  skipped: 'CI ignorée',
  none: 'Pas de CI',
}

const METHOD_LABELS: Record<MergeMethod, string> = {
  merge: 'Merge commit',
  squash: 'Squash',
  rebase: 'Rebase',
}

type UI = ElementTable

const headline = (mr: MRView): { text: string; color: string } => {
  if (mr.state === 'merged') {
    return { text: '✓ Mergée', color: 'merged' }
  }
  if (mr.state === 'closed') {
    return { text: '✗ Fermée', color: 'inactive' }
  }
  if (mr.mergeable) {
    return { text: '✓ Prête à merger', color: 'success' }
  }
  if (mr.autoMergeOn) {
    return { text: '● Auto-merge activé : mergée dès que tout est vert', color: 'suggestion' }
  }
  const color = mr.ci === 'failed' ? 'error' : 'warning'

  return { text: `✗ ${mr.blocker ?? 'Pas encore mergeable'}`, color }
}

const checkRow = (ui: UI, check: Check, index: number) => (
  <ui.Box key={`check-${index}`} flexDirection="row" gap={1}>
    <ui.Text color={COLORS[check.state]}>{ICONS[check.state]}</ui.Text>
    <ui.Text wrap="truncate-end">
      {check.name}
      {check.group ? <ui.Text dimColor> · {check.group}</ui.Text> : null}
    </ui.Text>
    {check.url ? <ui.Link key={`log-${index}`} href={check.url} label="logs" /> : null}
  </ui.Box>
)

const noticeRow = (ui: UI, message: Notice | null) =>
  message ? <ui.Text color={message.tone === 'ok' ? 'success' : 'error'}>{message.text}</ui.Text> : null

function detailTree(
  ui: UI,
  $: EngineInterface,
  options: PluginOptions,
  mr: MRView,
  state: { running: string | null; picked: MergeMethod | null; message: Notice | null },
) {
  const chosen = methodFor($, options, mr, state.picked)
  const top = headline(mr)
  const counts = mr.checks.reduce<Record<CheckState, number>>(
    (total, check) => ({ ...total, [check.state]: total[check.state] + 1 }),
    { success: 0, failed: 0, running: 0, pending: 0, canceled: 0, skipped: 0, none: 0 },
  )
  // Failed first, then running, so what blocks the merge is on top.
  const order: CheckState[] = ['failed', 'running', 'pending', 'canceled', 'success', 'skipped', 'none']
  const checks = [...mr.checks].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
  const isOpen = mr.state === 'open'
  const working = state.running !== null

  return (
    <ui.Box flexDirection="column" gap={1}>
      <ui.Box flexDirection="column">
        <ui.Text weight="semibold">{mr.title}</ui.Text>
        <ui.Text dimColor wrap="truncate-end">
          {refLabel(mr.ref)} · {mr.sourceBranch} → {mr.targetBranch} · @{mr.author}
          {mr.isDraft ? ' · brouillon' : ''}
        </ui.Text>
      </ui.Box>

      <ui.Box flexDirection="column">
        <ui.Text color={top.color} weight="semibold">{top.text}</ui.Text>
        <ui.Text>
          <ui.Text color={COLORS[mr.ci]}>{ICONS[mr.ci]} {CI_LABELS[mr.ci]}</ui.Text>
          {mr.checks.length > 0 ? (
            <ui.Text dimColor>
              {' '}({counts.success} ok
              {counts.failed > 0 ? `, ${counts.failed} en échec` : ''}
              {counts.running + counts.pending > 0 ? `, ${counts.running + counts.pending} en cours` : ''})
            </ui.Text>
          ) : null}
        </ui.Text>
        <ui.Text color={mr.approved ? 'success' : undefined}>{mr.approvals}</ui.Text>
      </ui.Box>

      {isOpen ? (
        <ui.Box flexDirection="row" gap={1} flexWrap="wrap">
          {mr.mergeable ? (
            <ui.Button key="merge" variant="primary" hotkey="m" onPress={() => act($, options, mr, 'merge')}>
              {state.running === 'merge' ? 'Merge…' : `Merger (${METHOD_LABELS[chosen]})`}
            </ui.Button>
          ) : null}
          {mr.canAutoMerge ? (
            <ui.Button key="auto" variant="primary" hotkey="a" onPress={() => act($, options, mr, 'auto')}>
              {state.running === 'auto' ? 'Activation…' : 'Merger quand c’est vert'}
            </ui.Button>
          ) : null}
          {mr.autoMergeOn ? (
            <ui.Button key="cancel-auto" onPress={() => act($, options, mr, 'cancel-auto')}>
              Annuler l'auto-merge
            </ui.Button>
          ) : null}
          {mr.approved ? null : (
            <ui.Button key="approve" hotkey="p" onPress={() => act($, options, mr, 'approve')}>
              {state.running === 'approve' ? 'Approbation…' : 'Approuver'}
            </ui.Button>
          )}
          <ui.Button key="refresh" hotkey="r" dimColor onPress={() => loadView($, options, mr.ref)}>
            Rafraîchir
          </ui.Button>
        </ui.Box>
      ) : null}

      {isOpen && mr.methods.length > 1 && (mr.mergeable || mr.canAutoMerge) ? (
        <ui.Box flexDirection="row" gap={1} flexWrap="wrap">
          <ui.Text dimColor>Méthode :</ui.Text>
          {mr.methods.map(each => (
            <ui.Button
              key={`method-${each}`}
              plain
              dimColor={each !== chosen}
              onPress={() => pickMethod($, each)}
            >
              {each === chosen ? `● ${METHOD_LABELS[each]}` : METHOD_LABELS[each]}
            </ui.Button>
          ))}
        </ui.Box>
      ) : null}

      {working ? <ui.Text dimColor>En cours…</ui.Text> : noticeRow(ui, state.message)}

      {checks.length > 0 ? (
        <ui.Box flexDirection="column">
          <ui.Text dimColor>Checks</ui.Text>
          {checks.map((check, index) => checkRow(ui, check, index))}
        </ui.Box>
      ) : null}

      <ui.Box flexDirection="row" gap={2}>
        <ui.Button key="back" plain dimColor hotkey="l" onPress={() => showList($, options)}>
          ← Mes MR
        </ui.Button>
        <ui.Link key="open-web" href={mr.ref.url} label="Ouvrir dans le navigateur" />
      </ui.Box>
    </ui.Box>
  )
}

function listRow(ui: UI, $: EngineInterface, options: PluginOptions, entry: ListEntry) {
  const status = entry.mergeable ? '✓ prête' : `✗ ${entry.blocker ?? ''}`

  return (
    <ui.Button key={`open-${entry.ref.url}`} plain onPress={() => showRef($, options, entry.ref)}>
      <ui.Text color={entry.mergeable ? 'success' : 'warning'}>{entry.mergeable ? '✓' : '●'}</ui.Text>{' '}
      {entry.title} <ui.Text dimColor>{refLabel(entry.ref)} · {entry.roles.join(', ')} · {status}</ui.Text>
    </ui.Button>
  )
}

function listTree(
  ui: UI,
  $: EngineInterface,
  options: PluginOptions,
  entries: ListEntry[],
  errors: string[],
  message: Notice | null,
) {
  return (
  <ui.Box flexDirection="column" gap={1}>
    <ui.Box flexDirection="row" gap={2}>
      <ui.Text weight="semibold">Mes MR et PR ouvertes</ui.Text>
      <ui.Button key="refresh-list" plain dimColor hotkey="r" onPress={() => refreshList($, options)}>
        Rafraîchir
      </ui.Button>
    </ui.Box>
    <ui.Text dimColor>Clic droit sur un lien de MR dans la conversation pour la voir ici, ou choisis-en une :</ui.Text>
    {entries.length === 0 && errors.length === 0 ? <ui.Text dimColor>Aucune MR ouverte.</ui.Text> : null}
    <ui.Box flexDirection="column">{entries.map(entry => listRow(ui, $, options, entry))}</ui.Box>
    {errors.map(error => (
      <ui.Text key={`error-${error}`} color="error">
        {error}
      </ui.Text>
    ))}
    {noticeRow(ui, message)}
  </ui.Box>
  )
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'mr',
      description: 'Voir la CI d’une MR/PR et la merger : /mr <lien>, ou /mr pour la liste',
    })
    $.clock.every(POLL_MS, () => {
      poll($, options).catch(() => undefined)
    })

    return next(e)
  })

  on('command.run', { command: 'mr' }, async ($, e) => {
    const ref = findLink(e.args, githubHosts(options))
    if (ref) {
      await showRef($, options, ref)
      const shown = await shownView($)

      return { text: shown ? `${refLabel(ref)} : ${shown.blocker ?? 'prête à merger'}` : `${refLabel(ref)} ouverte dans le panneau.` }
    }
    if (e.args.trim() !== '') {
      return { text: 'Pas de lien de MR GitLab ou de PR GitHub reconnu. Exemple : /mr https://gitlab.com/groupe/projet/-/merge_requests/12' }
    }
    await showList($, options)

    return { text: 'Panneau des MR ouvert.' }
  })

  on('ui.render', { component: 'ContextMenu' }, ($, e, next) => {
    const ref = parseLink(e.props.link?.href ?? '', githubHosts(options))
    if (!ref) {
      return next(e)
    }
    const ui = $.ui.resolve(e)
    const label = refLabel(ref)

    return (
      <ui.Box flexDirection="column">
        <ui.Button key="mr-show" onPress={() => showRef($, options, ref)}>
          Voir la CI et merger <ui.Text dimColor>{label}</ui.Text>
        </ui.Button>
        <ui.Button key="mr-merge-now" onPress={() => mergeFromLink($, options, ref, 'now')}>
          Merger maintenant si c'est vert <ui.Text dimColor>{label}</ui.Text>
        </ui.Button>
        <ui.Button key="mr-merge-auto" onPress={() => mergeFromLink($, options, ref, 'auto')}>
          Merger dès que c'est vert <ui.Text dimColor>{label}</ui.Text>
        </ui.Button>
      </ui.Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { screen: shownScreen, view: shown, ref, loading: isLoading, running, picked, message, entries, errors } =
      await paneState($)
    if (shownScreen === 'list') {
      if (isLoading && entries.length === 0) {
        return <ui.Text dimColor>Chargement des MR…</ui.Text>
      }

      return listTree(ui, $, options, entries, errors, message)
    }
    if (!shown) {
      return (
        <ui.Box flexDirection="column" gap={1}>
          <ui.Text dimColor>{isLoading && ref ? `Chargement de ${refLabel(ref)}…` : 'Aucune MR chargée.'}</ui.Text>
          {noticeRow(ui, message)}
          <ui.Button key="back-empty" plain dimColor onPress={() => showList($, options)}>
            ← Mes MR
          </ui.Button>
        </ui.Box>
      )
    }

    return detailTree(ui, $, options, shown, { running, picked, message })
  })
}
