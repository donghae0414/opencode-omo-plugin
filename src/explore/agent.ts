import type { Plugin } from "@opencode/plugin"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "./prompt.ts"

type Rule = { action: string; resource: string; effect: "allow" | "deny" }

// Programs that only read. opencode checks each command of a shell line (split at |, &&, ;, and $(...)) against the
// rules, and a pattern ending in " *" also matches the bare program.
const READ_ONLY_PROGRAMS = [
  "ls", "cat", "head", "tail", "wc", "file", "stat", "du", "df", "tree", "pwd", "realpath", "readlink", "basename",
  "dirname", "which", "diff", "cmp", "grep", "egrep", "fgrep", "rg", "find", "jq", "sort", "uniq", "cut", "tr", "nl",
  "echo", "sha256sum", "md5sum",
]
const READ_ONLY_GIT = [
  "status", "log", "show", "diff", "blame", "grep", "ls-files", "ls-tree", "cat-file", "rev-parse", "rev-list",
  "describe", "shortlog", "show-ref", "merge-base", "for-each-ref", "stash list",
]
// `git branch`, `git remote` and `git tag` also create and delete, so only these exact listing forms are allowed.
const READ_ONLY_GIT_EXACT = [
  "git branch", "git branch -a", "git branch -r", "git branch -v", "git branch -vv", "git branch --show-current",
  "git remote", "git remote -v", "git tag",
]
const READ_ONLY_GH = [
  "pr view", "pr list", "pr diff", "pr checks", "pr status", "issue view", "issue list", "issue status", "run view",
  "run list", "repo view", "release view", "release list", "search",
]
// Flags that make an allowed program write files or run other commands. They come after the allows so they win.
// 이 목록은 차단 목록이다. 패턴은 명령의 원문과 비교한다. 그래서 따옴표나 역슬래시로 나눈 옵션(`--c''ompress-program`),
// 변수 확장(`$x`), 묶은 짧은 옵션(`tree -aR`, `file -bC`)은 일치하지 않는다. 부분 문자열 패턴은 같은 문자열이 있는
// 무해한 인자도 거부한다(예: `sort` 인자의 `--co`).
const WRITING_FORMS = [
  "*>*", // any output redirect: >, >>, &>, 2>, >|, <>
  "find *-exec*", "find *-ok*", "find *-delete*", "find *-fprint*", "find *-fls*",
  // `--pre COMMAND`와 `--hostname-bin COMMAND`는 다른 프로그램을 실행한다. ripgrep은 긴 옵션의 약어를 받지 않는다.
  "rg *--pre*", "rg *--hostname-bin*",
  "git *--output*", "git *--ext-diff*", "git grep *-O*", "git grep *--open-files-in-pager*",
  // GNU getopt는 긴 옵션의 약어를 받는다. `--co`는 `--compress-program PROG`(PROG 실행)의 가장 짧은 약어이다.
  "sort *-o*", "sort *--output*", "sort *--co*",
  // `uniq IN OUT`은 OUT 파일을 쓴다. 인자가 두 개 이상이면 거부한다. 끝의 " *"는 opencode에서 생략 가능하므로 "?*"로 끝낸다. 그래서 `uniq -c FILE`도 거부한다.
  "uniq * ?*",
  // `-o FILE`은 FILE을 쓴다. `-R`은 각 디렉터리에 `00Tree.html`을 쓴다.
  "tree *-o*", "tree *-R*",
  // `-C`, `--compile`(약어 `--co`)은 `.mgc` 파일을 쓴다.
  "file *-C*", "file *--co*",
]

const shell = (effect: Rule["effect"]) => (resource: string): Rule => ({ action: "shell", resource, effect })

export const EXPLORE_SHELL_RULES: readonly Rule[] = [
  shell("deny")("*"),
  ...[
    ...READ_ONLY_PROGRAMS.map((program) => `${program} *`),
    ...READ_ONLY_GIT.map((command) => `git ${command} *`),
    ...READ_ONLY_GIT_EXACT,
    ...READ_ONLY_GH.map((command) => `gh ${command} *`),
  ].map(shell("allow")),
  ...WRITING_FORMS.map(shell("deny")),
]

// Our transform runs after opencode's built-in agent plugin and before its config agent plugin, so a user's own
// `agents.explore` settings still replace what is set here.
/** `tools`는 explore가 호출할 수 있는 읽기 전용 플러그인 도구이다. 등록된 LSP 도구와 `ast_grep_search`이다. */
export async function registerExploreAgent(agent: Pick<Plugin.Context["agent"], "transform">, tools: readonly string[]) {
  await agent.transform((editor) => {
    if (!editor.get("explore")) return
    editor.update("explore", (item) => {
      item.description = EXPLORE_DESCRIPTION
      item.system = buildExplorePrompt(new Set(tools))
      // The built-in explore allows every shell command; its prompt alone asks for read-only ones.
      item.permissions = item.permissions.filter((rule) =>
        !(rule.action === "shell" && rule.resource === "*" && rule.effect === "allow"))
      // 규칙은 마지막에 일치한 규칙이 이긴다. 도구 허용 규칙과 셸 규칙은 내장 전체 거부 규칙 바로 뒤에 둔다.
      // 그래서 사용자가 추가한 규칙은 이 규칙들보다 뒤에 온다.
      const denyAll = item.permissions.findIndex((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "deny")
      item.permissions.splice(denyAll + 1, 0,
        ...tools.map((action) => ({ action, resource: "*", effect: "allow" as const })),
        ...EXPLORE_SHELL_RULES)
    })
  })
}
