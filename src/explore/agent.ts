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
const WRITING_FORMS = [
  "*>*", // any output redirect: >, >>, &>, 2>, >|, <>
  "find *-exec*", "find *-ok*", "find *-delete*", "find *-fprint*", "find *-fls*",
  "rg *--pre*",
  "git *--output*", "git *--ext-diff*", "git grep *-O*", "git grep *--open-files-in-pager*",
  "sort *-o*", "sort *--output*",
  "tree *-o*",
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
/** `tools` are the read-only plugin tools explore may call: the registered LSP tools and `ast_grep_search`. */
export async function registerExploreAgent(agent: Pick<Plugin.Context["agent"], "transform">, tools: readonly string[]) {
  await agent.transform((editor) => {
    if (!editor.get("explore")) return
    editor.update("explore", (item) => {
      item.description = EXPLORE_DESCRIPTION
      item.system = buildExplorePrompt(new Set(tools))
      // The built-in explore allows every shell command; its prompt alone asks for read-only ones.
      item.permissions = item.permissions.filter((rule) =>
        !(rule.action === "shell" && rule.resource === "*" && rule.effect === "allow"))
      // Rules match last-wins: right after the built-in deny-all, the tool allows and the shell rules stay below any
      // rule a user adds.
      const denyAll = item.permissions.findIndex((rule) => rule.action === "*" && rule.resource === "*" && rule.effect === "deny")
      item.permissions.splice(denyAll + 1, 0,
        ...tools.map((action) => ({ action, resource: "*", effect: "allow" as const })),
        ...EXPLORE_SHELL_RULES)
    })
  })
}
