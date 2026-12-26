// senpi builtin/rules/rules/finder.ts, scanner.ts, project-root.ts, ordering.ts(fd94da8ccd)에서 옮겼다. 찾는 위치, 순서, symlink 처리는
// 원본과 같다. 수정: senpi `instructionScope`(지시문 범위)와 automount 검사는 없다. opencode는 플러그인에 지시문 범위를 주지 않는다.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs"
import type { Dirent } from "node:fs"
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path"
import {
  GLOBAL_DISTANCE,
  PROJECT_MARKERS,
  PROJECT_RULE_SUBDIRS,
  PROJECT_SINGLE_FILES,
  RULE_FILE_EXTENSIONS,
  SCANNER_EXCLUDED_DIRS,
  SCANNER_MAX_DEPTH,
  SOURCE_PRIORITY,
  USER_HOME_RULE_SUBDIRS,
  USER_HOME_SINGLE_FILES,
} from "./constants.ts"
import type { RuleCandidate, RuleSource } from "./types.ts"
import { userHomeDir } from "../memory/core/identity/home-directory.ts"

/**
 * 규칙 후보를 찾는다. `targetFile`이 없으면(정적) 프로젝트 루트만 보고, 있으면(동적) 대상 파일의 디렉터리부터 루트까지 걷는다.
 * 홈 규칙은 `homeDir`(기본값은 `HOME` 환경 변수, 없으면 `os.homedir()`)에서 찾는다.
 */
export function findRuleCandidates(projectRoot: string | null, targetFile: string | null, homeDir = userHomeDir()): RuleCandidate[] {
  return [
    ...(projectRoot === null ? [] : findProjectCandidates(resolve(projectRoot), targetFile)),
    ...findUserHomeCandidates(resolve(homeDir)),
  ]
}

function findProjectCandidates(root: string, targetFile: string | null): RuleCandidate[] {
  const walk = walkDirectories(root, targetFile)
  const distance = (step: number) => (targetFile === null ? 0 : step)
  const directories = walk.flatMap(({ directory, step }) =>
    PROJECT_RULE_SUBDIRS.flatMap(([parent, child]) =>
      scanRuleFiles(join(directory, parent, child)).map((path) => ({
        path, realPath: realPathOf(path), source: `${parent}/${child}` as RuleSource, distance: distance(step),
        isGlobal: false, isSingleFile: false, relativePath: toRelativePath(root, path),
      }))))
  const singles = walk.flatMap(({ directory, step }) =>
    PROJECT_SINGLE_FILES.flatMap((name) => {
      const path = join(directory, name)
      return isFile(path)
        ? [{ path, realPath: realPathOf(path), source: name as RuleSource, distance: distance(step), isGlobal: false, isSingleFile: true,
          relativePath: toRelativePath(root, path) }]
        : []
    }))
  return [...directories, ...singles]
}

function findUserHomeCandidates(home: string): RuleCandidate[] {
  const directories = USER_HOME_RULE_SUBDIRS.flatMap((subdir) =>
    scanRuleFiles(join(home, subdir)).map((path) => ({
      path, realPath: realPathOf(path), source: `~/${subdir}` as RuleSource, distance: GLOBAL_DISTANCE,
      isGlobal: true, isSingleFile: false, relativePath: toRelativePath(home, path),
    })))
  // 처음 있는 파일 하나만 쓴다.
  const single = USER_HOME_SINGLE_FILES.map((name) => join(home, name)).find(isFile)
  const singles = single === undefined ? [] : [{
    path: single, realPath: realPathOf(single), source: `~/${toRelativePath(home, single)}` as RuleSource, distance: GLOBAL_DISTANCE,
    isGlobal: true, isSingleFile: true, relativePath: toRelativePath(home, single),
  }]
  return [...directories, ...singles]
}

function walkDirectories(root: string, targetFile: string | null): { directory: string; step: number }[] {
  if (targetFile === null) return [{ directory: root, step: 0 }]
  const start = dirname(resolve(targetFile))
  if (!isSameOrChild(start, root)) return [{ directory: root, step: 0 }]
  const walk: { directory: string; step: number }[] = []
  let directory = start
  while (true) {
    walk.push({ directory, step: walk.length })
    const parent = dirname(directory)
    if (relative(root, directory) === "" || parent === directory) return walk
    directory = parent
  }
}

/** 규칙 디렉터리 아래의 `.md`·`.mdc` 파일을 이름 순서로 재귀로 찾는다. 같은 실제 디렉터리는 한 번만 본다. */
export function scanRuleFiles(rootDir: string): string[] {
  const results: string[] = []
  const visited = new Set<string>()
  const scan = (directory: string, depth: number) => {
    let real: string
    let entries: Dirent[]
    try {
      real = realpathSync.native(directory)
      entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
    } catch {
      return
    }
    if (visited.has(real)) return
    visited.add(real)
    for (const entry of entries) {
      const path = join(directory, entry.name)
      const kind = entry.isSymbolicLink() ? targetKind(path) : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : undefined
      if (kind === "directory" && !SCANNER_EXCLUDED_DIRS.has(entry.name) && depth < SCANNER_MAX_DEPTH) scan(path, depth + 1)
      if (kind === "file" && RULE_FILE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) results.push(path)
    }
  }
  if (isDirectory(rootDir)) scan(rootDir, 0)
  return results
}

/** `startPath`에서 위로 걸으면서 `PROJECT_MARKERS` 중 하나가 있는 첫 디렉터리이다. symlink는 실제 경로로 푼다. */
export function findProjectRoot(startPath: string): string | null {
  let current: string
  try {
    const real = realpathSync.native(resolve(startPath))
    current = statSync(real).isDirectory() ? real : dirname(real)
  } catch {
    return null
  }
  while (true) {
    if (PROJECT_MARKERS.some((marker) => existsSync(join(current, marker)))) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/**
 * 표시 파일로 찾은 루트를 그 위의 가장 가까운 `.git` 디렉터리로 넓힌다. 그래서 workspace 구성원(하위 `package.json`, `Cargo.toml`)의
 * 파일도 저장소 수준의 규칙을 받는다. 홈 디렉터리의 `.git`(dotfiles 저장소)은 보지 않는다. `.git`이 없으면 루트를 그대로 둔다.
 */
export function widenToRepositoryRoot(projectRoot: string | null, homeDir = userHomeDir()): string | null {
  if (projectRoot === null) return null
  const home = canonicalPath(homeDir)
  let current = canonicalPath(projectRoot)
  while (current !== home) {
    if (existsSync(join(current, ".git"))) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return projectRoot
}

/** 홈 규칙이 뒤에 오고, 거리, 출처 순서, 상대 경로, 실제 경로 순서로 정렬한다. 같으면 원래 순서를 지킨다. */
export function sortCandidates<T extends RuleCandidate>(candidates: readonly T[]): T[] {
  const priority = (candidate: RuleCandidate) => SOURCE_PRIORITY.get(candidate.source) ?? Infinity
  return [...candidates].sort((left, right) =>
    Number(left.isGlobal) - Number(right.isGlobal) || left.distance - right.distance || priority(left) - priority(right) ||
    compare(left.relativePath, right.relativePath) || compare(left.realPath, right.realPath))
}

export function isSameOrChild(child: string, parent: string): boolean {
  const path = relative(parent, resolve(child))
  return path === "" || (!path.startsWith("..") && !isAbsolute(path))
}

export function canonicalPath(path: string): string {
  try {
    return realpathSync.native(resolve(path))
  } catch {
    return resolve(path)
  }
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function targetKind(path: string): "directory" | "file" | undefined {
  try {
    const stats = statSync(path)
    return stats.isDirectory() ? "directory" : stats.isFile() ? "file" : undefined
  } catch {
    return undefined
  }
}

function isFile(path: string): boolean {
  return targetKind(path) === "file"
}

function isDirectory(path: string): boolean {
  return targetKind(path) === "directory"
}

function realPathOf(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

function toRelativePath(root: string, path: string): string {
  return posix.normalize(relative(root, path).replaceAll("\\", "/"))
}
