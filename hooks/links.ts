import type { MRRef } from '../types'

const GITLAB_PATH = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:[/?#]|$)/
const GITHUB_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/
const URL_IN_TEXT = /https?:\/\/[^\s<>()"'`]+/g

/** Reads a GitLab merge request or GitHub pull request link; anything else is undefined. */
export const parseLink = (
  href: string,
  githubHosts: readonly string[],
): MRRef | undefined => {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return undefined
  }
  const host = url.host.toLowerCase()
  const gitlab = GITLAB_PATH.exec(url.pathname)
  if (gitlab) {
    const project = decodeURIComponent(gitlab[1] ?? '')
    const number = Number(gitlab[2])

    return {
      provider: 'gitlab',
      host,
      project,
      number,
      url: `${url.protocol}//${url.host}/${project}/-/merge_requests/${number}`,
    }
  }
  const github = GITHUB_PATH.exec(url.pathname)
  if (github && githubHosts.includes(host)) {
    const project = `${github[1]}/${github[2]}`
    const number = Number(github[3])

    return {
      provider: 'github',
      host,
      project,
      number,
      url: `${url.protocol}//${url.host}/${project}/pull/${number}`,
    }
  }

  return undefined
}

/** The first merge request link found in free text, such as a command's arguments. */
export const findLink = (
  text: string,
  githubHosts: readonly string[],
): MRRef | undefined => {
  for (const match of text.match(URL_IN_TEXT) ?? []) {
    const ref = parseLink(match.replace(/[.,;:!?]+$/, ''), githubHosts)
    if (ref) {
      return ref
    }
  }

  return undefined
}

export const refLabel = (ref: MRRef): string =>
  `${ref.project}${ref.provider === 'github' ? '#' : '!'}${ref.number}`

export const sameRef = (a: MRRef | null, b: MRRef | null): boolean =>
  a !== null &&
  b !== null &&
  a.provider === b.provider &&
  a.host === b.host &&
  a.project.toLowerCase() === b.project.toLowerCase() &&
  a.number === b.number

export const hostList = (value: unknown): string[] =>
  typeof value === 'string'
    ? value
        .split(',')
        .map(host => host.trim().toLowerCase())
        .filter(host => host.length > 0)
    : []
