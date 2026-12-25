// senpi builtin/rules/rules/engine.ts, cache.ts(fd94da8ccd)에서 옮겼다. 고르는 규칙, 한 파일 규칙의 루트 선택, 중복 제거 키는 원본과 같다.
// 수정: 대상 파일 fingerprint와 탐색 캐시는 없다. 도구 결과마다 다시 찾는다. 같은 규칙은 세션 중복 제거가 막으므로 넣는 내용은 같다.
import { readFileSync } from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { PROJECT_SINGLE_FILES } from "./constants.ts"
import { canonicalPath, findProjectRoot, findRuleCandidates, isSameOrChild, sortCandidates, widenToRepositoryRoot } from "./finder.ts"
import { hashContent, matchRule } from "./matcher.ts"
import type { PathBases } from "./matcher.ts"
import { parseRule } from "./parser.ts"
import type { LoadedRule, MatchReason, RuleCandidate, RuleDiagnostic } from "./types.ts"

export type LoadResult = { readonly rules: LoadedRule[]; readonly diagnostics: RuleDiagnostic[] }

/** 테스트가 바꾸는 탐색 위치이다. */
export type EngineEnvironment = { readonly homeDir?: string }

const ROOT_SINGLE_FILE_SOURCES = new Set(PROJECT_SINGLE_FILES.filter((source) => !source.includes("/")))

/**
 * 세션 하나의 넣은 기록이다. senpi처럼 정적 블록에 넣은 규칙과 동적으로 넣은 규칙을 `<실제 경로>::<내용 hash>` 키로 기억한다.
 * 규칙 파일을 고치면 hash가 바뀌므로 다시 넣는다.
 */
export class RuleSession {
  private readonly staticKeys = new Set<string>()
  private readonly dynamicKeys = new Set<string>()

  markStatic(rule: LoadedRule) {
    this.staticKeys.add(dedupKey(rule))
  }

  markDynamic(rule: LoadedRule) {
    this.dynamicKeys.add(dedupKey(rule))
  }

  isInjected(rule: LoadedRule) {
    return this.staticKeys.has(dedupKey(rule)) || this.dynamicKeys.has(dedupKey(rule))
  }
}

/** senpi `loadStaticRules`이다. 프로젝트 루트의 한 파일 규칙(처음 하나)과 `alwaysApply` 규칙, 홈 규칙을 고른다. */
export function loadStaticRules(cwd: string, environment: EngineEnvironment = {}): LoadResult {
  const projectRoot = findProjectRoot(cwd)
  const diagnostics: RuleDiagnostic[] = []
  const rules: LoadedRule[] = []
  let rootSingleFileSelected = false
  for (const candidate of sortCandidates(findRuleCandidates(projectRoot, null, environment.homeDir))) {
    if (rootSingleFileSelected && isRootSingleFile(candidate)) continue
    const loaded = loadCandidate(candidate, projectRoot, diagnostics)
    if (loaded === undefined) continue
    const reason = loaded.frontmatter.alwaysApply === true ? "alwaysApply" : candidate.isSingleFile ? "single-file" : undefined
    if (reason === undefined) continue
    if (isRootSingleFile(candidate)) rootSingleFileSelected = true
    rules.push({ ...loaded, matchReason: reason })
  }
  return { rules: sortCandidates(rules), diagnostics }
}

/**
 * senpi `loadDynamicRules`이다. 대상 파일마다 그 파일의 디렉터리부터 저장소 루트까지의 규칙 중 맞는 규칙을 고른다. 한 프로젝트 루트에서
 * 루트의 한 파일 규칙은 맞은 첫 파일 하나만 쓴다. 여러 대상에서 같은 규칙은 한 번만 넣는다.
 */
export function loadDynamicRules(targetPaths: readonly string[], environment: EngineEnvironment = {}): LoadResult {
  const diagnostics: RuleDiagnostic[] = []
  const rules: LoadedRule[] = []
  const seen = new Set<string>()
  const rootSelections = new Set<string>()
  for (const targetPath of new Set(targetPaths)) {
    const target = canonicalPath(targetPath)
    const projectRoot = widenToRepositoryRoot(findProjectRoot(target), environment.homeDir)
    for (const candidate of sortCandidates(findRuleCandidates(projectRoot, target, environment.homeDir))) {
      const rootKey = projectRoot !== null && isRootSingleFile(candidate) ? projectRoot : undefined
      if (rootKey !== undefined && rootSelections.has(rootKey)) continue
      const loaded = loadCandidate(candidate, projectRoot, diagnostics)
      if (loaded === undefined) continue
      const reason = matchRule(loaded.frontmatter, candidate.isSingleFile, pathBases(projectRoot, target, candidate))
      if (reason === undefined) continue
      if (rootKey !== undefined) rootSelections.add(rootKey)
      const key = dedupKey(loaded)
      if (seen.has(key)) continue
      seen.add(key)
      rules.push({ ...loaded, matchReason: reason })
    }
  }
  return { rules: sortCandidates(rules), diagnostics }
}

function loadCandidate(candidate: RuleCandidate, projectRoot: string | null, diagnostics: RuleDiagnostic[]): (LoadedRule & { matchReason: MatchReason }) | undefined {
  if (!candidate.isGlobal && (projectRoot === null || !isSameOrChild(candidate.realPath, canonicalPath(projectRoot)))) {
    diagnostics.push({ severity: "warning", source: candidate.path, message: "Rule file resolves outside project root" })
    return undefined
  }
  let content: string
  try {
    content = readFileSync(candidate.path, "utf8")
  } catch {
    diagnostics.push({ severity: "warning", source: candidate.path, message: "Unable to read rule file" })
    return undefined
  }
  const parsed = parseRule(content)
  if (parsed.diagnostic !== undefined) diagnostics.push({ severity: "warning", source: candidate.path, message: parsed.diagnostic })
  return { ...candidate, frontmatter: parsed.frontmatter, body: parsed.body, contentHash: hashContent(content), matchReason: "single-file" }
}

function isRootSingleFile(candidate: RuleCandidate): boolean {
  return candidate.isSingleFile && ROOT_SINGLE_FILE_SOURCES.has(candidate.source) && candidate.relativePath === candidate.source
}

/** 대상 파일을 프로젝트 루트, 규칙의 범위 디렉터리, 파일 이름 기준으로 비교한다. 규칙의 glob은 그 규칙 파일이 있는 범위를 기준으로 맞는다. */
function pathBases(projectRoot: string | null, target: string, candidate: RuleCandidate): PathBases {
  const name = basename(target)
  if (projectRoot === null) return { projectRelative: name, basename: name }
  const projectRelative = relative(projectRoot, target)
  const scope = scopeDirectory(projectRoot, candidate)
  return scope === undefined ? { projectRelative, basename: name } : { projectRelative, scopeRelative: relative(scope, target), basename: name }
}

function scopeDirectory(projectRoot: string, candidate: RuleCandidate): string | undefined {
  if (candidate.isGlobal) return undefined
  if (candidate.isSingleFile) return dirname(candidate.path)
  const index = candidate.relativePath.indexOf(candidate.source)
  if (index === -1) return projectRoot
  const scope = candidate.relativePath.slice(0, index).replace(/\/$/, "")
  return scope.length === 0 ? projectRoot : join(projectRoot, scope)
}

function dedupKey(rule: LoadedRule): string {
  return `${rule.realPath}::${rule.contentHash}`
}
