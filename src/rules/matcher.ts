// senpi builtin/rules/rules/matcher.ts(fd94da8ccd)에서 옮겼다. 규칙과 picomatch 옵션(`bash`, `dot`)은 원본과 같다.
// 수정: 컴파일한 패턴의 LRU 캐시는 없다. 규칙 수가 적어서 매번 컴파일한다.
import { createHash } from "node:crypto"
import picomatch from "picomatch"
import type { MatchReason, RuleFrontmatter } from "./types.ts"

const PICOMATCH_OPTIONS = { bash: true, dot: true }

/** 대상 파일을 비교할 경로들이다(POSIX). `scopeRelative`는 규칙 파일이 있는 범위 디렉터리 기준이다. */
export type PathBases = { readonly projectRelative: string; readonly scopeRelative?: string; readonly basename: string }

/** 맞으면 이유, 맞지 않으면 undefined이다. 한 파일 규칙과 `alwaysApply` 규칙은 언제나 맞는다. `!`로 시작하는 패턴은 제외 패턴이다. */
export function matchRule(frontmatter: RuleFrontmatter, isSingleFile: boolean, bases: PathBases): MatchReason | undefined {
  if (isSingleFile) return "single-file"
  if (frontmatter.alwaysApply === true) return "alwaysApply"
  const patterns = [...new Set((frontmatter.globs === undefined ? [] : [frontmatter.globs].flat()).map(toPosix))]
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"))
  const negative = patterns.filter((pattern) => pattern.startsWith("!")).map((pattern) => picomatch(pattern.slice(1), PICOMATCH_OPTIONS))
  const paths = [bases.projectRelative, bases.scopeRelative, bases.basename].flatMap((path) => (path ? [toPosix(path)] : []))
  for (const pattern of positive) {
    const isMatch = picomatch(pattern, PICOMATCH_OPTIONS)
    const path = paths.find((candidate) => isMatch(candidate))
    if (path === undefined) continue
    return negative.some((excluded) => excluded(path)) ? undefined : { kind: "glob", pattern }
  }
  return undefined
}

export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex")
}

function toPosix(path: string): string {
  return path.replaceAll("\\", "/")
}
