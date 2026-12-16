// omo 원본 omo-senpi `components/memory/project-memory-grants.ts`(oh-my-openagent 12aa4f6e90)를 옮겼다. 규칙과 판정은 원문 그대로이다.
// 바꾼 점:
// - `containedRelativePath`, `resolveSegmentwise`는 플러그인이 옮긴 `guard-path-resolution.ts`의 것을 쓴다.
// - macOS automount 판정은 플러그인의 `read-path.ts` 함수를 쓴다. 그 함수는 `options.platform`이 아니라 `process.platform`을 본다.
// - grant는 omo처럼 메모리의 WeakMap에 둔다(AGENTS.md 상태 저장 규칙 3). 키는 세션 바인딩마다 하나인 문맥 객체(`identityContext`)이다.
// - `isGrantedProjectMemoryNoteRead`를 더했다. opencode `read`는 디렉터리를 받으면 항목 목록을 돌려준다(opencode
//   `core/src/tool/plugin/read.ts`의 "Read directory"). senpi `read`는 파일 바이트만 읽는다. 그래서 omo에서는 grant가 목록을 열지 않는다.
//   이 플러그인의 guard와 권한 훅은 이 판정을 써서 디렉터리 대상을 grant로 보지 않는다. 그래서 omo와 같게 노트 파일 읽기만 열린다.
//   이 판정은 없는 대상도 grant로 보지 않는다. opencode `read`는 없는 파일을 받으면 그 폴더(없으면 가장 가까운 상위 폴더)에서
//   비슷한 이름을 최대 3개 제안한다("Did you mean one of these?"). senpi `read`는 "없음"만 돌려준다. 그래서 omo의 판정을 그대로
//   두면 grant가 목록을 여는 것과 같다. 없는 노트의 read는 guard의 원래 판정(다른 identity → 거부)으로 간다. omo와 다른 점은
//   오류 문구("없음" 대신 거부 문구)뿐이다.
import * as path from "node:path"

import { lstatSync, realpath, realpathSync, statSync } from "./core/fs/resilient"
import type { MemoryIdentityContext } from "./context"
import { containedRelativePath, resolveSegmentwise, type PathContainmentOptions } from "./guard-path-resolution.ts"
import { isDarwinAutomountTriggerPath } from "./read-path.ts"

// Read-only exceptions to the cross-identity memory denial (#10044). A bound identity may READ the
// committed notes of a project identity the project-scope resolver found inside its session's
// working tree, and only after that resolver returned it. Enumeration, writes, the repo directory
// itself, its git metadata and reserved `system/` tree, and every other identity stay denied. The
// check runs on the canonical path, so a symlink committed into a granted repo cannot reach out of it.
const grants = new WeakMap<MemoryIdentityContext, Set<string>>()

// Compared case-insensitively on every platform: a `.GIT` or `System` entry in a memory repo is
// never note content, and on a case-insensitive volume it is the real git metadata.
const EXCLUDED_TOP_LEVEL = [".git", "system"]

export interface ProjectMemoryGrantOptions {
  /** Canonicalizes the repo; the tool-result path passes its session's memoized lookup. */
  readonly realPath?: (path: string) => Promise<string | undefined>
  /** Checked after canonicalizing: a session that shut down meanwhile is never granted. */
  readonly stillLive?: () => boolean
}

export async function grantProjectMemoryRead(
  context: MemoryIdentityContext,
  projectRepo: string,
  options: ProjectMemoryGrantOptions = {},
): Promise<void> {
  const root = await (options.realPath ?? canonicalAsync)(projectRepo)
  if (root === undefined || options.stillLive?.() === false) return
  let roots = grants.get(context)
  if (roots === undefined) {
    roots = new Set()
    grants.set(context, roots)
  }
  roots.add(root)
}

export function revokeProjectMemoryReads(context: MemoryIdentityContext): void {
  grants.delete(context)
}

/** `lstat` answers on the same filesystem `realpath` resolves; tests that fake one fake both. */
export interface ProjectMemoryReadCheckOptions extends PathContainmentOptions {
  readonly lstat?: (path: string) => { isDirectory(): boolean }
}

export function isGrantedProjectMemoryRead(
  context: MemoryIdentityContext,
  target: string,
  options: ProjectMemoryReadCheckOptions = {},
): boolean {
  const roots = grants.get(context)
  if (roots === undefined || roots.size === 0) return false
  const windows = (options.platform ?? process.platform) === "win32"
  const paths = windows ? path.win32 : path.posix
  const canonicalPath = options.realpath ?? realpathSync.native
  const lstat = options.lstat ?? lstatSync
  // A macOS automount trigger is never a granted repo note, and resolving it can park the host loop (#11545).
  if (!windows && isDarwinAutomountTriggerPath(paths.resolve(target))) return false
  const resolve = (input: string) => {
    if (input !== target) return canonicalPath(input)
    // A note that does not exist yet stays readable (the read reports it missing). A dot-free opener is
    // faithful through realpath alone; anything carrying `..` is walked segment by segment, because
    // realpath collapses it before the kernel resolves a link first.
    if (!windows && !input.split(paths.sep).includes("..")) {
      try {
        return canonicalPath(input)
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
      }
    }
    return resolveSegmentwise(input, { ...(options.platform === undefined ? {} : { platform: options.platform }), realpath: canonicalPath, lstat })
  }
  for (const root of roots) {
    try {
      // Roots are stored canonical; a root that now resolves elsewhere was replaced (for example by a
      // symlink into a third identity) and is no longer the repo the resolver granted.
      if (!samePath(canonicalPath(root), root, paths, windows)) continue
      const rel = containedRelativePath(target, root, { ...options, realpath: resolve })
      if (rel === undefined || rel === "") continue
      const first = rel.split(paths.sep)[0] ?? ""
      if (EXCLUDED_TOP_LEVEL.includes(first.toLowerCase())) continue
      return true
    } catch {
      // An absent or unreadable path is not a read grant; never trust a lexical fallback.
      continue
    }
  }
  return false
}

export interface ProjectMemoryNoteReadOptions extends ProjectMemoryReadCheckOptions {
  /** 링크를 따라가는 stat이다. opencode `read`도 링크를 따라가서 연다. */
  readonly stat?: (path: string) => { isDirectory(): boolean }
}

/** grant된 노트 파일의 읽기이다. 디렉터리 대상(목록)과 없는 대상(opencode `read`가 비슷한 이름을 제안한다)은 grant가 아니다. */
export function isGrantedProjectMemoryNoteRead(
  context: MemoryIdentityContext,
  target: string,
  options: ProjectMemoryNoteReadOptions = {},
): boolean {
  if (!isGrantedProjectMemoryRead(context, target, options)) return false
  try {
    return !(options.stat ?? statSync)(target).isDirectory()
  } catch {
    // 없는 노트(ENOENT)와 그 밖의 오류는 grant로 보지 않는다.
    return false
  }
}

function samePath(left: string, right: string, paths: typeof path.posix, windows: boolean): boolean {
  const a = paths.normalize(left)
  const b = paths.normalize(right)
  return windows ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function canonicalAsync(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}
