// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/omo-senpi/src/components/git-master/index.ts(커밋 5579848571)를 opencode 도구 훅으로 옮겼다.
// 수정: senpi는 스킬을 `read` 도구로 불러온다. opencode는 스킬을 `skill` 도구로 불러오고, 모델은 같은 파일을 `read` 도구로 읽을 수도 있다.
// 그래서 omo의 `read` 훅(`.../git/SKILL.md`)에 더해 `skill` 도구 결과도 바꾼다. 두 도구 모두 `execute.before`(옛 이름)와
// `execute.after`(결과)를 쓴다. Code Mode 스크립트 안의 `read`는 바꾸지 않는다.
import { existsSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { safeHook } from "../hooks.ts"
import type { Log, Warn } from "../hooks.ts"
import type { GitMasterSettings } from "../options.ts"
import { resultBlocks } from "../tool-result.ts"
import type { ResultBlock } from "../tool-result.ts"
import { carriesAttributionDirective, GIT_SKILL_NAME, isGitSkillName, resolveGitMasterSkillAdditions } from "./injection.ts"
import type { GitMasterSkillAdditions } from "./injection.ts"

type Context = Pick<Plugin.Context, "tool"> & {
  readonly skill: Pick<Plugin.Context["skill"], "list">
  readonly location: { readonly directory: string }
}

const SKILL_TOOL = "skill"
const READ_TOOL = "read"
const SKILL_FILE_NAME = "SKILL.md"
// opencode `Skill.toModelOutput`(`core/src/skill.ts`)의 머리 두 줄이다. senpi `read` 결과의 frontmatter 자리이다.
const SKILL_OUTPUT_HEADER = /^<skill_content name="[^"]*">\r?\n# Skill: [^\n]*\r?\n\r?\n/
// opencode `read` 결과(`core/src/tool/plugin/read.ts`의 `toModelContent`)의 머리 줄(`Read file <path>, lines 1-61`)과, 쪽이 1행에서
// 시작하면 `N: ` 번호가 붙은 frontmatter이다. senpi `read` 결과에는 번호가 없으므로 omo는 frontmatter만 본다.
const READ_OUTPUT_HEADER = /^Read file [^\n]*\r?\n(?:1: ---\r?\n(?:\d+: [^\n]*\r?\n)*?\d+: ---\r?\n)?/

function field(input: unknown, key: string): string | undefined {
  const value = typeof input === "object" && input !== null ? (input as Record<string, unknown>)[key] : undefined
  return typeof value === "string" ? value : undefined
}

/** omo `gitSkillDirName`이다. 경로의 마지막 두 마디가 git 스킬 디렉터리(옛 이름 포함)와 `SKILL.md`이면 그 디렉터리 이름이다. */
function gitSkillDirName(filePath: string): string | undefined {
  const segments = filePath.replaceAll("\\", "/").split("/")
  if (segments.at(-1) !== SKILL_FILE_NAME) return undefined
  const dirName = segments.at(-2)
  return dirName !== undefined && isGitSkillName(dirName) ? dirName : undefined
}

/**
 * omo `redirectRetiredSkillRead`처럼 옛 이름(`git-master`)의 스킬이 없고 `git`이 있으면 `git`을 불러온다. 사용자가 옛 이름의 스킬을 두었으면
 * 그 스킬을 그대로 불러온다.
 */
async function redirectRetiredSkill(ctx: Context, event: ToolHooks["execute.before"]) {
  const id = field(event.input, "id")
  if (id === undefined || id === GIT_SKILL_NAME || !isGitSkillName(id)) return
  const listed = (await ctx.skill.list({ location: { directory: ctx.location.directory } })).data.map((info) => String(info.id))
  if (listed.includes(id) || !listed.includes(GIT_SKILL_NAME)) return
  event.input = { ...(event.input as Record<string, unknown>), id: GIT_SKILL_NAME }
}

/**
 * omo `redirectRetiredSkillRead`이다. `.../git-master/SKILL.md`가 없고 `.../git/SKILL.md`가 있으면 그 파일을 읽는다. 상대 경로는 opencode
 * `read`처럼 작업 디렉터리에서 찾고, 바꾼 경로도 모델이 쓴 형식(상대·절대)을 지킨다.
 */
function redirectRetiredSkillRead(ctx: Context, event: ToolHooks["execute.before"]) {
  const filePath = field(event.input, "path")
  if (filePath === undefined) return
  const dirName = gitSkillDirName(filePath)
  if (dirName === undefined || dirName === GIT_SKILL_NAME) return
  const absolute = (path: string) => isAbsolute(path) ? path : join(ctx.location.directory, path)
  const current = join(dirname(dirname(filePath)), GIT_SKILL_NAME, SKILL_FILE_NAME)
  if (existsSync(absolute(filePath)) || !existsSync(absolute(current))) return
  event.input = { ...(event.input as Record<string, unknown>), path: current }
}

/** 접두어 블록은 omo처럼 스킬 본문 앞에 온다. opencode 결과의 머리(`header`) 뒤이다. */
function rewriteAfterHeader(text: string, header: RegExp, rewrite: (text: string) => string) {
  const head = header.exec(text)?.[0] ?? ""
  return `${head}${rewrite(text.slice(head.length))}`
}

/** omo `tool_result` 훅의 본문이다. 첫 텍스트 블록을 다시 쓰고, 지시문이 결과에 아직 없으면 별도 텍스트 블록으로 붙인다. */
function applyAdditions(event: Extract<ToolHooks["execute.after"], { readonly status: "completed" }>, header: RegExp, additions: GitMasterSkillAdditions) {
  const blocks = resultBlocks(event.result)
  const firstTextIndex = blocks.findIndex((block) => block.type === "text")
  const content: ResultBlock[] = blocks.map((block, index) =>
    index === firstTextIndex && block.type === "text" ? { ...block, text: rewriteAfterHeader(block.text, header, additions.rewriteSkillText) } : block)
  const texts = blocks.flatMap((block) => block.type === "text" ? [block.text] : [])
  const appendDirective = additions.directive !== undefined && !carriesAttributionDirective(texts)
  event.result = { ...event.result, content: appendDirective ? [...content, { type: "text", text: additions.directive! }] : content }
}

/** 바꿀 결과이면 그 결과의 머리 형식이다. `skill` 도구는 git 스킬 이름, `read`는 git 스킬의 `SKILL.md` 경로이다. */
function gitSkillResultHeader(event: ToolHooks["execute.after"]): RegExp | undefined {
  if (event.status !== "completed") return undefined
  if (event.tool === SKILL_TOOL) {
    const id = field(event.input, "id")
    return id !== undefined && isGitSkillName(id) ? SKILL_OUTPUT_HEADER : undefined
  }
  if (event.tool !== READ_TOOL || event.codemode) return undefined
  const filePath = field(event.input, "path")
  return filePath !== undefined && gitSkillDirName(filePath) !== undefined ? READ_OUTPUT_HEADER : undefined
}

export async function registerGitMaster(ctx: Context, settings: GitMasterSettings, { warn, log }: { readonly warn: Warn; readonly log: Log }) {
  const additions = resolveGitMasterSkillAdditions(settings)
  await ctx.tool.hook("execute.before", safeHook(warn, async (event: ToolHooks["execute.before"]) => {
    if (event.tool === SKILL_TOOL) await redirectRetiredSkill(ctx, event)
    else if (event.tool === READ_TOOL && !event.codemode) redirectRetiredSkillRead(ctx, event)
  }))
  if (additions === undefined) return
  await ctx.tool.hook("execute.after", safeHook(warn, (event: ToolHooks["execute.after"]) => {
    const header = gitSkillResultHeader(event)
    if (header === undefined || event.status !== "completed") return
    log(`git-master settings applied ${JSON.stringify({
      commitFooter: settings.commit_footer, includeCoAuthoredBy: settings.include_co_authored_by, gitEnvPrefix: settings.git_env_prefix,
    })}`)
    applyAdditions(event, header, additions)
  }))
}
