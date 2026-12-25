// senpi builtin/rules/rules/types.ts(fd94da8ccd)에서 옮겼다. 수정: senpi `instructionScope`와 `enabledSources`는 없다. opencode는
// 플러그인에 지시문 범위를 주지 않고, senpi도 `enabledSources`를 바꾸는 설정이 없다.

/** 규칙 markdown 파일의 YAML frontmatter이다. 파서가 `paths`(Claude)와 `applyTo`(Copilot)를 `globs`로 합친다. */
export type RuleFrontmatter = {
  description?: string
  globs?: string | string[]
  alwaysApply?: boolean
}

/** 규칙 파일을 읽은 결과이다. `body`에는 frontmatter가 없다. frontmatter를 읽지 못했으면 `diagnostic`이 있다. */
export type ParsedRule = {
  readonly frontmatter: RuleFrontmatter
  readonly body: string
  readonly diagnostic?: string
}

export type RuleSource =
  | ".opencode-omo/rules"
  | ".pi/rules"
  | ".omo/rules"
  | ".claude/rules"
  | ".cursor/rules"
  | ".github/instructions"
  | ".github/copilot-instructions.md"
  | "AGENTS.md"
  | "CLAUDE.md"
  | "CONTEXT.md"
  | "~/.opencode-omo/rules"
  | "~/.pi/rules"
  | "~/.omo/rules"
  | "~/.opencode/rules"
  | "~/.claude/rules"
  | "~/.config/opencode/AGENTS.md"
  | "~/.claude/CLAUDE.md"

/**
 * 찾은 규칙 파일 후보이다. `path`는 찾은 그대로의 절대 경로(symlink일 수 있음)이고 `realPath`는 중복 제거에 쓰는 실제 경로이다.
 * `distance`는 대상 파일의 디렉터리에서 규칙 디렉터리까지의 거리이다(0은 같은 디렉터리, 홈 규칙은 `GLOBAL_DISTANCE`).
 * `relativePath`는 프로젝트 루트(홈 규칙은 홈) 기준의 POSIX 경로이다.
 */
export type RuleCandidate = {
  readonly path: string
  readonly realPath: string
  readonly source: RuleSource
  readonly distance: number
  readonly isGlobal: boolean
  readonly isSingleFile: boolean
  readonly relativePath: string
}

/** 규칙이 대상 파일에 맞은 이유이다. */
export type MatchReason = "alwaysApply" | "single-file" | { readonly kind: "glob"; readonly pattern: string }

/** 넣을 준비가 된 규칙이다. */
export type LoadedRule = RuleCandidate & {
  readonly frontmatter: RuleFrontmatter
  readonly body: string
  readonly contentHash: string
  readonly matchReason: MatchReason
}

export type RuleDiagnostic = {
  readonly severity: "warning" | "error"
  readonly source: string
  readonly message: string
}

export type RulesMode = "static" | "dynamic" | "both" | "off"

/** 플러그인 옵션 `rules`이다. senpi `pi-rules-mode`, `PI_RULES_MAX_RULE_CHARS`, `PI_RULES_MAX_RESULT_CHARS`에 대응한다. */
export type RulesSettings = {
  readonly mode: RulesMode
  readonly maxRuleChars: number
  readonly maxResultChars: number
}
