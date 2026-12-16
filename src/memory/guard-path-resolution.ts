// omo 원본 utils `src/path-containment.ts`(oh-my-openagent 4cda6c98f2)의 경로 해석기를 옮겼다.
// oh-my-openagent 4cda6c98f2까지의 수정(6bf0887a19, e718a26729, e04fd565f8, a683abc783)을 반영했다.
// 바꾼 점: 기본 파일시스템 조회에는 이 플러그인의 재시도 래퍼를 쓴다.
// `containedRelativePath`(oh-my-openagent 12aa4f6e90 `path-containment.ts:33-37,54-68`)는 project-memory-grants를 위해 옮겼다.
import { posix, win32 } from "node:path"
import { lstatSync, realpathSync } from "./core/fs/resilient"

type PathLookup = {
  readonly realpath: (path: string) => string
  readonly lstat: (path: string) => { isDirectory(): boolean }
  readonly allowMissing?: boolean
}

type SegmentwiseResolveOptions = Partial<PathLookup> & { readonly platform?: NodeJS.Platform }

export interface PathContainmentOptions {
  readonly platform?: NodeJS.Platform
  /** Native filesystem realpath lookup; injected only for alternate filesystems/tests. */
  readonly realpath?: (path: string) => string
}

/** The canonical child's path relative to the canonical parent ("" for the parent itself), or undefined when outside. */
export function containedRelativePath(
  child: string,
  parent: string,
  options: PathContainmentOptions = {},
): string | undefined {
  const paths = (options.platform ?? process.platform) === "win32" ? win32 : posix
  // Injected filesystems own whole-path resolution; the native resolver needs the segment-wise walk.
  const resolve =
    options.realpath ?? ((input: string) => resolveSegmentwise(input, { ...options, allowMissing: false }))
  const canonicalChild = paths.normalize(resolve(child))
  const canonicalParent = paths.normalize(resolve(parent))
  const relative = paths.relative(canonicalParent, canonicalChild)
  const escapes = relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)
  return escapes ? undefined : relative
}

/**
 * Canonicalizes `target` the way `open(2)` resolves it: symlinks expand one segment at a time, so a
 * `..` after a link climbs from the link's target, never from the literal string. Lexically
 * normalizing the path before resolving links can instead name a different file.
 *
 * A remainder that does not exist yet keeps its segments verbatim, because a missing note stays
 * readable; `allowMissing: false` refuses it instead. A `.`, `..` or empty segment inside such a
 * remainder throws: collapsing it would once again name a path the opener never reaches. A relative
 * target is anchored at the canonical working directory, as `open(2)` anchors it.
 */
export function resolveSegmentwise(target: string, options: SegmentwiseResolveOptions = {}): string {
  if (target.length === 0) throw new PathLookupError("ENOENT", "empty path")

  const realpath = options.realpath ?? realpathSync.native
  const lstat = options.lstat ?? lstatSync
  // Windows collapses dot segments before the kernel sees them, so the lexical path is what opens; the
  // existing prefix still resolves natively (8.3 short names included) and a missing remainder is appended.
  if ((options.platform ?? process.platform) === "win32") {
    return resolveWindowsLexical(target, { ...options, realpath, lstat })
  }

  const absolute = posix.isAbsolute(target) ? target : `${realpath(".")}/${target}`
  let resolved = posix.parse(absolute).root
  let missing: string[] | undefined
  for (const segment of absolute.split("/")) {
    if (missing !== undefined) {
      if (segment === "" || segment === "." || segment === "..") throw unresolvable(target)
      missing.push(segment)
      continue
    }
    if (!lstat(resolved).isDirectory()) throw notDirectory(target)
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      resolved = posix.dirname(resolved)
      continue
    }
    const candidate = posix.join(resolved, segment)
    try {
      resolved = realpath(candidate)
    } catch (error) {
      if (!isMissing(error)) throw error
      // A dangling link is an entry, not a missing note: its target could appear outside the repo later.
      if (isEntry(candidate, lstat)) throw error
      // A missing remainder can only live under a directory.
      if (!lstat(resolved).isDirectory()) throw error
      if (options.allowMissing === false) throw unresolvable(target)
      missing = [segment]
    }
  }
  return missing === undefined ? resolved : posix.join(resolved, ...missing)
}

class PathLookupError extends Error {
  readonly name = "PathLookupError"
  constructor(readonly code: "ENOENT" | "ENOTDIR" | "EINVAL", message: string) {
    super(message)
  }
}

function unresolvable(target: string): PathLookupError {
  return new PathLookupError("ENOENT", `unresolvable remainder: ${target}`)
}

function notDirectory(target: string): PathLookupError {
  return new PathLookupError("ENOTDIR", `not a directory: ${target}`)
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function isEntry(input: string, lstat: PathLookup["lstat"]): boolean {
  try {
    lstat(input)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/** A missing note may have a plain missing suffix, not a traversal through an unverified directory. */
function checkWindowsMissingSuffix(target: string, { realpath, lstat }: PathLookup): void {
  const root = win32.parse(target).root
  let prefix = win32.resolve(root || ".")
  for (const segment of target.slice(root.length).split(/[\\/]/)) {
    if (segment === "" || segment === "." || segment === "..") {
      try {
        if (!lstat(realpath(prefix)).isDirectory()) throw notDirectory(target)
      } catch (error) {
        if (isMissing(error)) throw unresolvable(target)
        throw error
      }
    }
    prefix = win32.resolve(prefix, segment)
  }
}

function resolveWindowsLexical(target: string, lookup: PathLookup): string {
  const { realpath, lstat, allowMissing } = lookup
  // Device namespaces do not have the ordinary DOS path normalization contract.
  if (/^[\\/]{2}[?.][\\/]/.test(target)) throw new PathLookupError("EINVAL", "unsupported Windows device path")
  const lexical = win32.resolve(target)
  const root = win32.parse(lexical).root
  const missing: string[] = []
  let current = lexical
  for (;;) {
    let ancestor: string
    try {
      ancestor = realpath(current)
    } catch (error) {
      if (!isMissing(error)) throw error
      // A dangling link is an entry, not a missing note; the root itself always exists.
      if (isEntry(current, lstat) || current.length <= root.length) throw error
      missing.unshift(win32.basename(current))
      current = win32.dirname(current)
      continue
    }
    if (missing.length === 0) {
      if ((target.endsWith("\\") || target.endsWith("/")) && !lstat(ancestor).isDirectory()) {
        throw notDirectory(target)
      }
      return ancestor
    }
    if (!lstat(ancestor).isDirectory()) throw notDirectory(ancestor)
    if (allowMissing === false) throw unresolvable(target)
    checkWindowsMissingSuffix(target, lookup)
    return win32.join(ancestor, ...missing)
  }
}
