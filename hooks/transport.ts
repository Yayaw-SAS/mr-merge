import type { EngineInterface, PluginOptions } from 'claude-code'

type GraphQLReply = { data?: unknown; errors?: { message: string }[]; message?: string }

function option(options: PluginOptions, name: string): string {
  const value = options[name]

  return typeof value === 'string' ? value.trim() : ''
}

const firstLine = (text: string): string =>
  text
    .split('\n')
    .map(line => line.trim())
    .find(line => line.length > 0) ?? ''

const httpMessage = (service: string, status: number, text: string): string => {
  let detail = ''
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown }
    detail = String(body.message ?? body.error ?? '')
  } catch {
    detail = firstLine(text).slice(0, 200)
  }
  if (status === 401) {
    return `${service} : token refusé (401).`
  }

  return `${service} : erreur ${status}${detail ? ` : ${detail}` : ''}`
}

async function runCli(
  $: EngineInterface,
  argv: string[],
  stdin?: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const tool = argv[0] ?? ''
  try {
    return await $.process.run(argv, { stdin, timeoutMs: 45_000 })
  } catch {
    throw new Error(
      `${tool} n'est pas disponible ici. Installe-le et connecte-le (${tool} auth login), ou renseigne un token dans les réglages du mod.`,
    )
  }
}

const parse = (text: string, service: string): unknown => {
  if (text.trim() === '') {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`${service} : réponse illisible (${firstLine(text).slice(0, 120)})`)
  }
}

// MARK: GitHub

const githubApiRoot = (host: string): string =>
  host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`

export async function githubGraphQL(
  $: EngineInterface, options: PluginOptions,
  host: string,
  query: string,
  variables: Record<string, unknown>,
  { strict = true } = {},
): Promise<unknown> {
  const body = JSON.stringify({ query, variables })
  const token = option(options, 'githubToken')
  let reply: GraphQLReply
  if (token) {
    const url =
      host === 'github.com' ? 'https://api.github.com/graphql' : `https://${host}/api/graphql`
    const res = await $.http.fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body,
    })
    if (!res.ok && res.status !== 200) {
      throw new Error(httpMessage('GitHub', res.status, res.text))
    }
    reply = parse(res.text, 'GitHub') as GraphQLReply
  } else {
    const run = await runCli($, ['gh', 'api', 'graphql', '--hostname', host, '--input', '-'], body)
    let parsed: GraphQLReply | null = null
    try {
      parsed = parse(run.stdout, 'GitHub') as GraphQLReply | null
    } catch {
      parsed = null
    }
    if (parsed === null) {
      throw new Error(`gh : ${firstLine(run.stderr || run.stdout) || `code ${run.exitCode}`}`)
    }
    reply = parsed
  }
  if (reply.data == null && typeof reply.message === 'string') {
    throw new Error(`GitHub : ${reply.message}`)
  }
  const message = (reply.errors ?? []).map(error => error.message).join(' ')
  if (message && (strict || reply.data == null)) {
    throw new Error(`GitHub : ${message}`)
  }

  return reply.data
}

export async function githubRest(
  $: EngineInterface,
  options: PluginOptions,
  host: string,
  method: string,
  path: string,
  fields?: Record<string, string | number | boolean>,
): Promise<unknown> {
  const token = option(options, 'githubToken')
  const body = fields ? JSON.stringify(fields) : undefined
  if (token) {
    const res = await $.http.fetch(`${githubApiRoot(host)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body } : {}),
    })
    if (!res.ok) {
      throw new Error(httpMessage('GitHub', res.status, res.text))
    }

    return parse(res.text, 'GitHub')
  }
  const argv = ['gh', 'api', '--hostname', host, '-X', method, path.slice(1)]
  if (body) {
    argv.push('--input', '-')
  }
  const run = await runCli($, argv, body)
  if (run.exitCode !== 0) {
    let detail = firstLine(run.stderr || run.stdout)
    try {
      const reply = JSON.parse(run.stdout) as { message?: unknown }
      if (typeof reply.message === 'string') {
        detail = reply.message
      }
    } catch {
      // stdout was not JSON: keep the CLI's own line.
    }
    throw new Error(`GitHub : ${detail || `code ${run.exitCode}`}`)
  }

  return parse(run.stdout, 'GitHub')
}

// MARK: GitLab

export type GitLabField = string | number | boolean

/**
 * Calls the GitLab REST API (path relative to /api/v4, no leading slash).
 * `host` undefined uses glab's default host.
 */
export async function gitlab(
  $: EngineInterface, options: PluginOptions,
  host: string | undefined,
  method: string,
  path: string,
  fields: Record<string, GitLabField> = {},
): Promise<unknown> {
  const token = option(options, 'gitlabToken')
  if (token) {
    const base = `https://${host ?? 'gitlab.com'}/api/v4/`
    const hasBody = method !== 'GET' && Object.keys(fields).length > 0
    const res = await $.http.fetch(base + path, {
      method,
      headers: {
        'private-token': token,
        accept: 'application/json',
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
      },
      ...(hasBody ? { body: JSON.stringify(fields) } : {}),
    })
    if (!res.ok) {
      throw new Error(httpMessage('GitLab', res.status, res.text))
    }

    return parse(res.text, 'GitLab')
  }
  const argv = ['glab', 'api', '-X', method]
  if (host) {
    argv.push('--hostname', host)
  }
  for (const [name, value] of Object.entries(fields)) {
    argv.push('-F', `${name}=${String(value)}`)
  }
  argv.push(path)
  const run = await runCli($, argv)
  if (run.exitCode !== 0) {
    let detail = firstLine(run.stderr || run.stdout)
    try {
      const body = JSON.parse(run.stdout) as { message?: unknown }
      if (body.message !== undefined) {
        detail = typeof body.message === 'string' ? body.message : JSON.stringify(body.message)
      }
    } catch {
      // stdout was not JSON: keep the CLI's own line.
    }
    throw new Error(`GitLab : ${detail || `code ${run.exitCode}`}`)
  }

  return parse(run.stdout, 'GitLab')
}

export const encodeProject = (project: string): string => encodeURIComponent(project)
