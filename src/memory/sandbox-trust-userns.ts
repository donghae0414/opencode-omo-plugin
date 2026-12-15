// omo-native `trust-userns.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 동작을 바꾸지 않았다.

import { lstatSync, readFileSync } from "node:fs"
import { dirname, posix, resolve } from "node:path"

export const USERNS_ROOTS_ENV = "OMO_ENGINE_TRUST_USERNS_ROOTS"
const MAX_ENTRIES = 64

type ReadText = (path: string) => string

export interface UsernsView {
  readonly namespaced: boolean
  readonly overflowUid: number | null
  readonly attested: ReadonlySet<string>
}

export interface InodeStat {
  readonly uid: number
  readonly dev: bigint
  readonly ino: bigint
}

const IDENTITY_MAP = /^\s*0\s+0\s+4294967295\s*$/
const INODE = /^\d+:\d+$/
const readProc: ReadText = (path) => readFileSync(path, "utf8")

function initialNamespace(read: ReadText): boolean | null {
  try {
    return IDENTITY_MAP.test(read("/proc/self/uid_map"))
  } catch {
    return null
  }
}

const entryKey = (path: string, inode: string): string => `${path}\n${inode}`

/** 절대 경로와 "dev:ino" 쌍의 제한된 JSON 목록만 인정한다. */
function parseAttestation(text: string | undefined): Set<string> {
  if (text === undefined) return new Set()
  try {
    const entries: unknown = JSON.parse(text)
    if (!Array.isArray(entries) || entries.length > MAX_ENTRIES) return new Set()
    const keys = new Set<string>()
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2) return new Set()
      const [path, inode] = entry as unknown[]
      if (
        typeof path !== "string" ||
        !posix.isAbsolute(path) ||
        posix.normalize(path) !== path ||
        (path.length > 1 && path.endsWith("/")) ||
        typeof inode !== "string" ||
        !INODE.test(inode)
      )
        return new Set()
      keys.add(entryKey(path, inode))
    }
    return keys
  } catch {
    return new Set()
  }
}

/** /proc을 읽을 수 없으면 소유권 검사를 완화하지 않는다. */
export function readUsernsView(env: NodeJS.ProcessEnv, read: ReadText = readProc): UsernsView {
  let overflowUid: number | null = null
  try {
    const text = read("/proc/sys/kernel/overflowuid").trim()
    overflowUid = /^\d+$/.test(text) ? Number(text) : null
  } catch {}
  return {
    namespaced: initialNamespace(read) === false,
    overflowUid,
    attested: parseAttestation(env[USERNS_ROOTS_ENV]),
  }
}

/**
 * 사용자 네임스페이스는 매핑하지 않은 모든 소유자를 overflow UID로 표시한다.
 * 호출자가 초기 네임스페이스에서 root 소유권을 확인한 경로와 장치 번호, inode 번호가 모두 같아야 한다.
 */
export function attestedOverflowRoot(view: UsernsView, path: string, stat: InodeStat): boolean {
  return (
    view.namespaced &&
    view.overflowUid !== null &&
    stat.uid === view.overflowUid &&
    view.attested.has(entryKey(path, `${stat.dev}:${stat.ino}`))
  )
}

export function attestUsernsRoots(paths: readonly string[], read: ReadText = readProc): string | undefined {
  if (initialNamespace(read) !== true) return undefined
  const entries = new Map<string, [string, string]>()
  for (const path of paths) {
    let current = resolve(path)
    for (;;) {
      try {
        const stat = lstatSync(current, { bigint: true })
        const mode = Number(stat.mode)
        if (
          stat.isDirectory() &&
          !stat.isSymbolicLink() &&
          stat.uid === 0n &&
          ((mode & 0o022) === 0 || (mode & 0o1000) !== 0)
        )
          entries.set(current, [current, `${stat.dev}:${stat.ino}`])
      } catch {}
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  const list = [...entries.values()].sort(([a], [b]) => a.localeCompare(b)).slice(0, MAX_ENTRIES)
  return list.length === 0 ? undefined : JSON.stringify(list)
}

export function inheritedTrustPaths(marker: string | undefined): string[] {
  try {
    const parsed = JSON.parse(marker ?? "") as { file?: unknown; defaults?: { file?: unknown; dir?: unknown } | null }
    return [parsed.file, parsed.defaults?.file, parsed.defaults?.dir].filter(
      (path): path is string => typeof path === "string",
    )
  } catch {
    return []
  }
}
