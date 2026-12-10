// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/ast-grep-mcp/src/pattern-hints.ts (커밋 3979885dd1).
// 수정: 코드는 바꾸지 않았다. 머리말을 추가하고 주석을 한국어로 옮겼다.

// pattern-hints.ts: ast-grep 패턴 검증과 메타변수 분석.
// packages/shared-skills/skills/ast-grep/scripts/ast_grep_helper.py에서 옮겼다.

// ---- 타입 ----

export type HintSeverity = "warn" | "reject" | "always-reject"

export interface Hint {
  code: string
  severity: HintSeverity
  message: string
}

export interface ValidationOpts {
  force?: boolean
  paths?: unknown
  limit?: unknown
}

export interface ValidationResult {
  ok: boolean
  rejected: boolean
  code: string | null
  hints: Hint[]
}

export interface MetavarSet {
  single: Set<string>
  multi: Set<string>
}

// ---- 상수: 표준 언어 25개와 별칭 ----

const LANGUAGES = new Set([
  "bash",
  "c",
  "cpp",
  "csharp",
  "css",
  "elixir",
  "go",
  "haskell",
  "html",
  "java",
  "javascript",
  "json",
  "kotlin",
  "lua",
  "nix",
  "php",
  "python",
  "ruby",
  "rust",
  "scala",
  "solidity",
  "swift",
  "typescript",
  "tsx",
  "yaml",
])

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  ts: "typescript",
  py: "python",
  py3: "python",
  rb: "ruby",
  rs: "rust",
  kt: "kotlin",
  ex: "elixir",
  hs: "haskell",
  sh: "bash",
  zsh: "bash",
  cc: "cpp",
  "c++": "cpp",
  cxx: "cpp",
  cs: "csharp",
  yml: "yaml",
  sol: "solidity",
  golang: "go",
}

const RE_BACKSLASH = /\\w|\\d|\\s|\\b/
const RE_DOT_STAR = /(?<!\$)\.\*|(?<!\$)\.\+/
// 정규식 문자 클래스를 엄격한 결정표로 감지한다.
//   다음 조건이 모두 참일 때만 감지한다.
//   1. 앞뒤 공백을 뺀 패턴 전체가 대괄호 식 하나이다: ^\[^?[^\]]+\]$
//   2. 쉼표가 없다(튜플, 배열, 구조 분해에는 쉼표가 있다).
//   3. 정규식 클래스 표시가 하나 이상 있다. 표시는 영숫자-영숫자 범위 하이픈([a-z], [A-Z], [0-9]),
//      맨 앞의 캐럿(^), 또는 안쪽 문자의 _ . 공백 중 하나이다.
//   이 규칙은 [a, b], obj[foo_bar], type T = [A, B], arr[0], obj["key"] 같은 올바른 코드를
//   잘못 감지하지 않게 한다.
function isRegexCharClass(pattern: string): boolean {
  const trimmed = pattern.trim()
  // 규칙 1: 패턴 전체가 대괄호 식 하나이다. 캐럿은 대괄호 안쪽에만 있을 수 있다.
  if (!/^\[\^?[^\]]+\]$/.test(trimmed)) return false
  // 안쪽 내용을 꺼낸다(대괄호 안쪽 맨 앞의 캐럿은 뺀다).
  const inner = trimmed.replace(/^\[\^?/, "").replace(/\]$/, "")
  // 규칙 2: 쉼표가 없다.
  if (inner.includes(",")) return false
  // 규칙 3: 정규식 클래스 표시가 하나 이상 있다.
  // 3a: 영숫자-영숫자 범위 하이픈([a-z], [A-Z], [0-9], [0-Z]).
  if (/[a-zA-Z0-9]-[a-zA-Z0-9]/.test(inner)) return true
  // 3b: 대괄호 안쪽 맨 앞의 캐럿([^a-z] 같은 부정 클래스).
  if (/^\[\^/.test(trimmed)) return true
  // 3c: 안쪽 문자에 밑줄, 점, 공백 중 하나가 있다.
  if (/[_. ]/.test(inner)) return true
  return false
}
const RE_DOUBLE_DOLLAR = /(?<!\$)\$\$(?!\$)[A-Za-z_]/
// 메타변수 형태의 토큰 $[A-Za-z_][A-Za-z0-9_]* 중 올바르지 않은 토큰을 찾는다.
// 올바른 토큰은 $_(와일드카드) 또는 $[A-Z][A-Z0-9_]*(모두 대문자)이다. $Foo, $Afoo 같은 대소문자 혼합은 올바르지 않다.
// 모든 $ 토큰을 찾아서 하나씩 검사한다.
const RE_ANY_METAVAR = /(?<!\$)\$(?!\$)([A-Za-z_][A-Za-z0-9_]*)/g

const RE_PY_TRAILING_COLON = /^\s*(?:def|class)\s+\$?\w+[^:]*:\s*$/m
// 불완전한 함수 형태: 선언에 매개변수는 있을 수 있지만 본문 중괄호가 없다.
// 이름만 있는 형태("function foo")와 본문 없이 매개변수만 있는 형태("function foo()")를 모두 찾는다.
const RE_JS_INCOMPLETE = /^\s*(?:async\s+)?function\s+\$?\w+(?:\([^)]*\))?\s*$/m
const RE_GO_INCOMPLETE = /^\s*func\s+\$?\w+(?:\([^)]*\))?\s*$/m
const RE_RUST_INCOMPLETE = /^\s*fn\s+\$?\w+(?:\([^)]*\))?\s*$/m

function normalizeLanguage(lang: string): string | null {
  if (typeof lang !== "string") return null
  const lower = lang.toLowerCase()
  const canonical = LANG_ALIASES[lower] ?? lower
  return LANGUAGES.has(canonical) ? canonical : null
}

function findAlternation(pattern: string): boolean {
  const stripped = pattern.replace(/'[^']*'|"[^"]*"|`[^`]*`/g, "")
  if (stripped.includes("||")) return false
  // `|`가 단어 문자, 메타변수 토큰($A), 호출식 foo()를 나누면 경고한다.
  // 해당하는 예: a|b, $A | $B, foo() | bar()
  return /(?:\w|\$\w+|\w+\(\))\s*\|\s*(?:\w|\$\w+|\w+\(\))/.test(stripped)
}

function isValidPaths(paths: unknown): boolean {
  if (!Array.isArray(paths)) return false
  if (paths.length === 0) return false
  return paths.every((p) => typeof p === "string" && p.length > 0)
}

function isValidLimit(limit: unknown): boolean {
  return typeof limit === "number" && Number.isFinite(limit) && Number.isInteger(limit) && limit > 0
}

export function extractMetavars(text: string): MetavarSet {
  const single = new Set<string>()
  const multi = new Set<string>()

  const reMulti = /\$\$\$([A-Z][A-Z0-9_]*)/g
  let m: RegExpExecArray | null
  while ((m = reMulti.exec(text)) !== null) {
    multi.add(m[1])
  }

  const reSingle = /(?<!\$)\$(?!\$)([A-Z][A-Z0-9_]*)/g
  while ((m = reSingle.exec(text)) !== null) {
    single.add(m[1])
  }

  return { single, multi }
}

export function validatePatternHints(pattern: string, language: string, opts: ValidationOpts = {}): ValidationResult {
  const force = opts.force ?? false
  const hints: Hint[] = []

  // --- 항상 거부하는 검사 ---

  if (pattern.trim().length === 0) {
    hints.push({ code: "PATTERN_EMPTY", severity: "always-reject", message: "Pattern is empty." })
  }

  const canonical = normalizeLanguage(language)
  if (canonical === null) {
    hints.push({
      code: "LANGUAGE_UNSUPPORTED",
      severity: "always-reject",
      message: `Language '${language}' is not supported. Use one of the 25 ast-grep languages.`,
    })
  }

  if (opts.paths !== undefined && !isValidPaths(opts.paths)) {
    hints.push({
      code: "INVALID_PATH",
      severity: "always-reject",
      message: "Paths must be a non-empty array of non-empty strings.",
    })
  }

  if (opts.limit !== undefined && !isValidLimit(opts.limit)) {
    hints.push({
      code: "INVALID_LIMIT",
      severity: "always-reject",
      message: "Limit must be a positive finite integer.",
    })
  }

  // 항상 거부하는 항목이 있으면 바로 반환한다.
  const alwaysReject = hints.find((h) => h.severity === "always-reject")
  if (alwaysReject) {
    return { ok: false, rejected: true, code: alwaysReject.code, hints }
  }

  // --- 강한 거부 검사(항상 수집한다. force가 아닐 때만 거부한다) ---

  if (RE_BACKSLASH.test(pattern)) {
    hints.push({
      code: "REGEX_BACKSLASH_ESCAPE",
      severity: "reject",
      message: "Backslash escapes (\\w, \\d, \\s, \\b) are regex, not ast-grep. Use $VAR for identifiers.",
    })
  }

  if (RE_DOT_STAR.test(pattern)) {
    hints.push({
      code: "REGEX_DOT_STAR",
      severity: "reject",
      message: "'.*' and '.+' are regex wildcards. Use $$$ for multiple nodes or $VAR for one.",
    })
  }

  if (isRegexCharClass(pattern)) {
    hints.push({
      code: "REGEX_CHAR_CLASS",
      severity: "reject",
      message: "Character classes like [a-z] are regex syntax. ast-grep has no AST equivalent.",
    })
  }

  // 언어별 불완전한 형태
  if (canonical === "python" && RE_PY_TRAILING_COLON.test(pattern)) {
    hints.push({
      code: "PATTERN_INCOMPLETE_FORM",
      severity: "reject",
      message: "Python pattern has trailing ':'. Drop the colon: 'def $FUNC($$$)' or 'class $C($$$)'.",
    })
  }
  if (
    (canonical === "javascript" || canonical === "typescript" || canonical === "tsx") &&
    RE_JS_INCOMPLETE.test(pattern)
  ) {
    hints.push({
      code: "PATTERN_INCOMPLETE_FORM",
      severity: "reject",
      message: "JS/TS function pattern is incomplete. Add params and body: 'function $NAME($$$) { $$$ }'.",
    })
  }
  if (canonical === "go" && RE_GO_INCOMPLETE.test(pattern)) {
    hints.push({
      code: "PATTERN_INCOMPLETE_FORM",
      severity: "reject",
      message: "Go function pattern is incomplete. Add params and body: 'func $NAME($$$) { $$$ }'.",
    })
  }
  if (canonical === "rust" && RE_RUST_INCOMPLETE.test(pattern)) {
    hints.push({
      code: "PATTERN_INCOMPLETE_FORM",
      severity: "reject",
      message: "Rust fn pattern is incomplete. Add params and body: 'fn $NAME($$$) -> $RET { $$$ }'.",
    })
  }

  if (RE_DOUBLE_DOLLAR.test(pattern)) {
    hints.push({
      code: "METAVAR_DOUBLE_DOLLAR",
      severity: "reject",
      message: "$$NAME is invalid. Use $$$NAME for multi-node capture or $NAME for single.",
    })
  }

  // 메타변수 형태의 모든 토큰을 검사한다. 토큰은 $_ 또는 모두 대문자이어야 한다.
  let m: RegExpExecArray | null
  RE_ANY_METAVAR.lastIndex = 0
  while ((m = RE_ANY_METAVAR.exec(pattern)) !== null) {
    const name = m[1]
    if (name === "_") continue // $_ 와일드카드는 올바르다
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
      hints.push({
        code: "INVALID_METAVAR_NAME",
        severity: "reject",
        message: `Metavariable name $${name} must be UPPERCASE (e.g. $${name.toUpperCase()}) or use $_ for wildcard.`,
      })
      break // 패턴마다 힌트 하나
    }
  }

  // --- 경고만 하는 검사(거부하지 않는다) ---

  if (findAlternation(pattern)) {
    hints.push({
      code: "BARE_ALTERNATION",
      severity: "warn",
      message: "Literal '|' may be a TS union or bitwise-or. If regex alternation, use separate calls.",
    })
  }

  // --- 결과를 정한다 ---

  const hardReject = hints.find((h) => h.severity === "reject")
  if (hardReject && !force) {
    return { ok: false, rejected: true, code: "PATTERN_HINT_REJECTED", hints }
  }

  return { ok: true, rejected: false, code: null, hints }
}

export function validateRewriteHints(
  pattern: string,
  rewrite: string,
  language: string,
  opts: ValidationOpts = {},
): ValidationResult {
  const force = opts.force ?? false

  // 먼저 패턴을 검증한다.
  const patternResult = validatePatternHints(pattern, language, opts)
  const hints = [...patternResult.hints]

  // 패턴에 항상 거부하는 항목(PATTERN_HINT_REJECTED가 아님)이 있으면 바로 반환한다.
  if (patternResult.rejected && patternResult.code !== "PATTERN_HINT_REJECTED") {
    return patternResult
  }

  // --- rewrite 전용의 항상 거부하는 검사 ---

  const pm = extractMetavars(pattern)
  const rm = extractMetavars(rewrite)
  const patternNames = new Set([...pm.single, ...pm.multi])
  const rewriteNames = new Set([...rm.single, ...rm.multi])

  // rewrite에 바인딩되지 않은 메타변수가 있다.
  for (const name of rewriteNames) {
    if (!patternNames.has(name)) {
      hints.push({
        code: "REWRITE_UNBOUND_METAVARIABLE",
        severity: "always-reject",
        message: `Rewrite uses metavariable $${name} not captured by pattern.`,
      })
      break
    }
  }

  // 개수 불일치(바인딩된 이름만 검사한다).
  for (const name of rewriteNames) {
    if (!patternNames.has(name)) continue
    const pSingle = pm.single.has(name)
    const pMulti = pm.multi.has(name)
    const rSingle = rm.single.has(name)
    const rMulti = rm.multi.has(name)
    if ((pSingle && !pMulti && rMulti && !rSingle) || (pMulti && !pSingle && rSingle && !rMulti)) {
      hints.push({
        code: "REWRITE_CARDINALITY_MISMATCH",
        severity: "always-reject",
        message: `Metavariable ${name} cardinality mismatch between pattern and rewrite.`,
      })
      break
    }
  }

  // --- 결과를 정한다 ---

  const alwaysReject = hints.find((h) => h.severity === "always-reject")
  if (alwaysReject) {
    return { ok: false, rejected: true, code: alwaysReject.code, hints }
  }

  // 패턴의 강한 거부(force가 아니면 전달한다).
  if (patternResult.rejected && !force) {
    return { ok: false, rejected: true, code: "PATTERN_HINT_REJECTED", hints }
  }

  return { ok: true, rejected: false, code: null, hints }
}
