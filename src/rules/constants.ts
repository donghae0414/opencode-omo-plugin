// senpi builtin/rules/rules/constants.ts(fd94da8ccd, code-yeongyu/pi-rules 0.2.0 vendored)에서 옮겼다. 값은 원본과 같다.
// 주석을 한국어로 옮겼다. 수정(오너 결정): 이 플러그인의 폴더 `.opencode-omo/rules`와 `~/.opencode-omo/rules`도 찾는다. senpi가
// 자기 폴더 `.pi/rules`를 `.omo/rules` 앞에 둔 것처럼 이 폴더를 맨 앞에 둔다. senpi 출처의 순서는 바꾸지 않는다.
import type { RuleSource } from "./types.ts"

/** `findProjectRoot`가 cwd에서 위로 걸으면서 찾는 프로젝트 루트 표시 파일과 디렉터리이다. */
export const PROJECT_MARKERS: readonly string[] = [".git", "pnpm-workspace.yaml", "package.json", "pyproject.toml", "Cargo.toml", "go.mod", ".venv"]

/** 프로젝트 규칙 디렉터리이다. 첫 값은 프로젝트 루트 아래의 부모 디렉터리이고, 둘째 값은 재귀로 찾는 하위 디렉터리이다. */
export const PROJECT_RULE_SUBDIRS: ReadonlyArray<readonly [string, string]> = [
  [".opencode-omo", "rules"],
  [".pi", "rules"],
  [".omo", "rules"],
  [".claude", "rules"],
  [".cursor", "rules"],
  [".github", "instructions"],
]

/** 한 파일 프로젝트 규칙이다. 언제나 적용하고 frontmatter는 없어도 된다. */
export const PROJECT_SINGLE_FILES: readonly string[] = [".github/copilot-instructions.md", "AGENTS.md", "CLAUDE.md", "CONTEXT.md"]

/** 사용자 홈의 규칙 디렉터리이다. */
export const USER_HOME_RULE_SUBDIRS: readonly string[] = [".opencode-omo/rules", ".pi/rules", ".omo/rules", ".opencode/rules", ".claude/rules"]

/** 사용자 홈의 한 파일 규칙이다. 처음 있는 파일 하나만 쓴다. */
export const USER_HOME_SINGLE_FILES: readonly string[] = [".config/opencode/AGENTS.md", ".claude/CLAUDE.md"]

/** 규칙 디렉터리에서 규칙 파일로 받는 확장자이다. */
export const RULE_FILE_EXTENSIONS: readonly string[] = [".md", ".mdc"]

/** 같은 거리의 규칙을 정렬하는 출처 순서이다. 작은 값이 먼저 온다. */
export const SOURCE_PRIORITY: ReadonlyMap<RuleSource, number> = new Map<RuleSource, number>([
  [".opencode-omo/rules", -1],
  [".pi/rules", 0],
  [".omo/rules", 1],
  [".claude/rules", 2],
  [".cursor/rules", 3],
  [".github/instructions", 4],
  [".github/copilot-instructions.md", 5],
  ["AGENTS.md", 6],
  ["CLAUDE.md", 7],
  ["CONTEXT.md", 8],
  ["~/.opencode-omo/rules", 99],
  ["~/.pi/rules", 100],
  ["~/.omo/rules", 101],
  ["~/.opencode/rules", 102],
  ["~/.claude/rules", 103],
  ["~/.config/opencode/AGENTS.md", 104],
  ["~/.claude/CLAUDE.md", 105],
])

/** 사용자 홈 규칙의 거리이다. */
export const GLOBAL_DISTANCE = 9999

/** 규칙 하나의 본문 글자 수 상한(기본값)이다. */
export const DEFAULT_MAX_RULE_CHARS = 12000

/** 한 번에 넣는 블록 전체의 글자 수 상한(기본값)이다. */
export const DEFAULT_MAX_RESULT_CHARS = 40000

/** 자른 규칙 끝에 붙는 안내문이다. `{path}`는 상대 경로이다. */
export const TRUNCATION_NOTICE = "\n\n[Rule truncated. Read full rule: {path}]"

/**
 * 결과 뒤에 동적 규칙을 넣는 opencode 내장 도구이다. senpi는 `read`, `edit`, `write`만 본다. opencode는 GPT 모델에게 `edit`·`write`
 * 대신 `patch`를 준다(실측 E218). 그래서 `patch`도 본다.
 */
export const TRACKED_TOOLS: ReadonlySet<string> = new Set(["read", "edit", "write", "patch"])

/** 모델에게 보이는 표시이다. 블록을 찾는 데는 쓰지 않는다. */
export const PROJECT_RULES_START_MARKER = "<project_rules>"
export const PROJECT_RULES_END_MARKER = "</project_rules>"
export const PROJECT_RULES_HEADING = "## Project Instructions"

/** senpi가 시스템 프롬프트에서 이 블록을 찾는 표시이다. 원문 그대로 둔다. */
export const PROJECT_RULES_REGION_START_MARKER = "<!--senpi:project-rules:1:start-->"
export const PROJECT_RULES_REGION_END_MARKER = "<!--senpi:project-rules:1:end-->"

/** 재귀 탐색에서 언제나 빼는 디렉터리이다. */
export const SCANNER_EXCLUDED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "build", ".turbo", ".next", "coverage"])

/** 재귀 탐색의 최대 깊이이다. */
export const SCANNER_MAX_DEPTH = 10
