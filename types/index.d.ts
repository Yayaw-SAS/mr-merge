export type Provider = 'github' | 'gitlab'

export type MergeMethod = 'merge' | 'squash' | 'rebase'

export type MRRef = {
  provider: Provider
  host: string
  project: string
  number: number
  url: string
}

export type CheckState =
  | 'success'
  | 'failed'
  | 'running'
  | 'pending'
  | 'canceled'
  | 'skipped'
  | 'none'

export type Check = {
  name: string
  group?: string
  state: CheckState
  url?: string
}

export type MRView = {
  ref: MRRef
  title: string
  author: string
  state: 'open' | 'merged' | 'closed'
  isDraft: boolean
  sourceBranch: string
  targetBranch: string
  ci: CheckState
  checks: Check[]
  approvals: string
  approved: boolean
  mergeable: boolean
  blocker?: string
  canAutoMerge: boolean
  autoMergeOn: boolean
  methods: MergeMethod[]
  nodeId?: string
  projectId?: number
  canDeleteBranch: boolean
  loadedAt: number
}

export type ListEntry = {
  ref: MRRef
  title: string
  ci: CheckState
  mergeable: boolean
  blocker?: string
  roles: string[]
  updatedAt: string
}

export type Notice = { text: string; tone: 'ok' | 'error' }

declare module 'claude-code' {
  interface PluginState {
    'mr-merge': {
      current: Shaped<MRRef | null>
      view: Shaped<MRView | null>
      list: Shaped<ListEntry[]>
      listErrors: Shaped<string[]>
      loading: Shaped<boolean>
      busy: Shaped<string | null>
      notice: Shaped<Notice | null>
      method: Shaped<MergeMethod | null>
      screen: Shaped<'detail' | 'list'>
    }
  }
}
