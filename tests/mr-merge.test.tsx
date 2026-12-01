import { expect, test } from 'claude-code/testing'

import { findLink, parseLink } from '../hooks/links'

const MR_URL = 'https://gitlab.example.com/infra/api/-/merge_requests/42'
const PR_URL = 'https://github.com/acme/app/pull/7/files'

const MENU = { plugin: 'mr-merge', surface: 'desktop', component: 'ContextMenu' } as const

const PANE = {
  plugin: 'mr-merge',
  component: 'Pane',
  requestId: 'mr',
  surface: 'desktop',
  props: {
    title: 'Merge requests',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const MR = {
  iid: 42,
  project_id: 9,
  title: 'Ajoute le cache',
  web_url: MR_URL,
  state: 'opened',
  draft: false,
  detailed_merge_status: 'mergeable',
  author: { username: 'dev' },
  updated_at: '2026-12-01T10:00:00Z',
  source_branch: 'cache',
  target_branch: 'main',
  source_project_id: 9,
  target_project_id: 9,
  merge_when_pipeline_succeeds: false,
  head_pipeline: { id: 77, status: 'success' },
}

const JOBS = [
  { id: 1, name: 'lint', stage: 'test', status: 'success', web_url: 'https://gitlab.example.com/j/1' },
  { id: 2, name: 'unit', stage: 'test', status: 'success', web_url: 'https://gitlab.example.com/j/2' },
]

/** Answers glab like a GitLab server would, and records every call. */
const fakeGlab = (calls: string[][], mr: Record<string, unknown> = MR) => (_: unknown, e: { argv: readonly string[] }) => {
  calls.push([...e.argv])
  const path = e.argv.at(-1) ?? ''
  let body: unknown = {}
  if (path.endsWith('/approvals')) {
    body = { approved: true, approvals_left: 0, approved_by: [{ user: { username: 'alice' } }] }
  } else if (path.includes('/jobs')) {
    body = JOBS
  } else if (path.endsWith('/merge')) {
    body = { ...mr, state: 'merged' }
  } else if (path.includes('merge_requests')) {
    body = mr
  }

  return { value: { exitCode: 0, stdout: JSON.stringify(body), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
}

type On = (event: string, hook: (...args: never[]) => unknown) => unknown

/** Stands for the engine calls the mod makes besides glab. */
const engine = (on: On, toasts: string[] = []) => {
  on('clock.now', () => ({ value: 1_000 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_: unknown, e: { text?: unknown }) => {
    toasts.push(String(e.text ?? ''))

    return { value: undefined }
  })
}

test('links: GitLab and GitHub merge request links are read, others are not', () => {
  expect(parseLink(MR_URL, ['github.com'])).toEqual({
    provider: 'gitlab',
    host: 'gitlab.example.com',
    project: 'infra/api',
    number: 42,
    url: MR_URL,
  })
  expect(parseLink(PR_URL, ['github.com'])?.url).toBe('https://github.com/acme/app/pull/7')
  expect(parseLink(PR_URL, [])).toBeUndefined()
  expect(parseLink('https://github.com/acme/app/issues/7', ['github.com'])).toBeUndefined()
  expect(findLink(`regarde ${MR_URL}.`, [])?.number).toBe(42)
})

test('menu: a merge request link gets three rows, another link none', async $ => {
  const onMr = await $.ui.mount({ ...MENU, props: { link: { href: MR_URL } } })
  expect(await onMr.find({ type: 'Button', key: 'mr-show' })).toBeDefined()
  expect(await onMr.find({ type: 'Button', key: 'mr-merge-now' })).toBeDefined()
  expect(await onMr.find({ type: 'Button', key: 'mr-merge-auto' })).toBeDefined()
  await onMr.unmount()

  const other = await $.ui.mount({ ...MENU, props: { link: { href: 'https://example.com/' } } })
  expect(await other.find({ type: 'Button' })).toBeUndefined()
  await other.unmount()
})

test('pane: a green merge request shows its checks and merges on one press', async ($, on) => {
  const calls: string[][] = []
  on('process.run', fakeGlab(calls))
  engine(on as unknown as On)

  const menu = await $.ui.mount({ ...MENU, props: { link: { href: MR_URL } } })
  await menu.press({ key: 'mr-show' })
  await menu.unmount()

  const pane = await $.ui.mount(PANE)
  expect((await pane.find({ type: 'Text', text: /Prête à merger/ }))?.text).toContain('Prête à merger')
  expect(await pane.find({ type: 'Text', text: /lint/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Approuvée \(alice\)/ })).toBeDefined()

  await pane.press({ key: 'merge' })
  const merge = calls.find(argv => argv.at(-1)?.endsWith('/merge'))
  expect(merge).toEqual([
    'glab', 'api', '-X', 'PUT', '--hostname', 'gitlab.example.com',
    '-F', 'squash=false', '-F', 'should_remove_source_branch=true',
    'projects/9/merge_requests/42/merge',
  ])
  await pane.unmount()
})

test('menu: "merge now" refuses a merge request whose CI still runs', async ($, on) => {
  const calls: string[][] = []
  on('process.run', fakeGlab(calls, { ...MR, detailed_merge_status: 'ci_still_running', head_pipeline: { id: 77, status: 'running' } }))
  const toasts: string[] = []
  engine(on as unknown as On, toasts)

  const menu = await $.ui.mount({ ...MENU, props: { link: { href: MR_URL } } })
  await menu.press({ key: 'mr-merge-now' })
  await menu.unmount()

  expect(calls.some(argv => argv.at(-1)?.endsWith('/merge'))).toBe(false)
  expect(toasts.join(' ')).toContain('CI en cours')
})

test('menu: "merge when green" turns on auto-merge while CI runs', async ($, on) => {
  const calls: string[][] = []
  on('process.run', fakeGlab(calls, { ...MR, detailed_merge_status: 'ci_still_running', head_pipeline: { id: 77, status: 'running' } }))
  engine(on as unknown as On)

  const menu = await $.ui.mount({ ...MENU, props: { link: { href: MR_URL } } })
  await menu.press({ key: 'mr-merge-auto' })
  await menu.unmount()

  const merge = calls.find(argv => argv.at(-1)?.endsWith('/merge'))
  expect(merge).toContain('merge_when_pipeline_succeeds=true')
})

const PULL = {
  number: 7,
  node_id: 'PR_node',
  title: 'Corrige le login',
  html_url: 'https://github.com/acme/app/pull/7',
  state: 'open',
  merged: false,
  draft: false,
  updated_at: '2026-12-01T10:00:00Z',
  user: { login: 'dev' },
  head: { ref: 'fix-login', sha: 'abc123', repo: { full_name: 'acme/app' } },
  base: { ref: 'main', repo: { full_name: 'acme/app' } },
  mergeable: true,
  mergeable_state: 'clean',
  auto_merge: null,
}

/** Answers gh like the GitHub REST API would, and records every call. */
const fakeGh = (calls: { argv: string[]; stdin?: string }[]) => (_: unknown, e: { argv: readonly string[]; init?: { stdin?: string } }) => {
  calls.push({ argv: [...e.argv], stdin: e.init?.stdin })
  const method = e.argv[e.argv.indexOf('-X') + 1]
  const path = e.argv[e.argv.indexOf('-X') + 2] ?? ''
  let body: unknown = {}
  if (method === 'PUT' && path.endsWith('/merge')) {
    body = { merged: true }
  } else if (method === 'DELETE') {
    body = ''
  } else if (path.endsWith('/check-runs?per_page=100')) {
    body = { check_runs: [{ id: 1, name: 'build', status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/app/runs/1' }] }
  } else if (path.endsWith('/status')) {
    body = { statuses: [] }
  } else if (path.includes('/reviews')) {
    body = [{ user: { login: 'bob' }, state: 'APPROVED' }]
  } else if (path === 'repos/acme/app/pulls/7') {
    body = PULL
  } else if (path === 'repos/acme/app') {
    body = { allow_merge_commit: false, allow_squash_merge: true, allow_rebase_merge: false, allow_auto_merge: true }
  }

  return { value: { exitCode: 0, stdout: body === '' ? '' : JSON.stringify(body), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
}

test('pane: a green GitHub pull request merges with the method the repository allows', async ($, on) => {
  const calls: { argv: string[]; stdin?: string }[] = []
  on('process.run', fakeGh(calls))
  engine(on as unknown as On)

  const menu = await $.ui.mount({ ...MENU, props: { link: { href: PR_URL } } })
  await menu.press({ key: 'mr-show' })
  await menu.unmount()

  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: /Prête à merger/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /build/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Approuvée \(bob\)/ })).toBeDefined()
  await pane.press({ key: 'merge' })
  const merge = calls.find(call => call.argv.includes('PUT'))
  expect(merge?.argv.at(-3)).toBe('repos/acme/app/pulls/7/merge')
  expect(merge?.stdin).toBe('{"merge_method":"squash"}')
  expect(calls.some(call => call.argv.includes('repos/acme/app/git/refs/heads/fix-login'))).toBe(true)
  await pane.unmount()
})
