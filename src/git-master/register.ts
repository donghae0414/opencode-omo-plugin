// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/omo-senpi/src/components/git-master/index.ts(커밋 5579848571)를 opencode `skill` 도구 훅으로 옮겼다.
// 수정: senpi는 스킬을 `read` 도구로 불러오므로 `.../git/SKILL.md`의 `read` 결과를 바꾼다. opencode는 스킬을 `skill` 도구로 불러온다. 그래서
// `skill` 도구의 `execute.before`(옛 이름)와 `execute.after`(결과)를 쓴다. `read`로 SKILL.md를 직접 읽은 결과는 바꾸지 않는다.
import type { Plugin } from "@opencode/plugin"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { safeHook } from "../hooks.ts"
import type { Log, Warn } from "../hooks.ts"
import type { GitMasterSettings } from "../options.ts"
import { resultBlocks } from "../tool-result.ts"
import type { ResultBlock } from "../tool-result.ts"
import { carriesAttributionDirective, GIT_SKILL_NAME, isGitSkillName, resolveGitMasterSkillAdditions } from "./injection.ts"

type Context = Pick<Plugin.Context, "tool"> & {
  readonly skill: Pick<Plugin.Context["skill"], "list">
  readonly location: { readonly directory: string }
}

const SKILL_TOOL = "skill"
// opencode `Skill.toModelOutput`(`core/src/skill.ts`)의 머리 두 줄이다. senpi `read` 결과의 frontmatter 자리이다.
const SKILL_OUTPUT_HEADER = /^<skill_content name="[^"]*">\r?\n# Skill: [^\n]*\r?\n\r?\n/

function skillID(input: unknown): string | undefined {
  const id = typeof input === "object" && input !== null ? (input as Record<string, unknown>).id : undefined
  return typeof id === "string" ? id : undefined
}

/**
 * omo `redirectRetiredSkillRead`처럼 옛 이름(`git-master`)의 스킬이 없고 `git`이 있으면 `git`을 불러온다. 사용자가 옛 이름의 스킬을 두었으면
 * 그 스킬을 그대로 불러온다.
 */
async function redirectRetiredSkill(ctx: Context, event: ToolHooks["execute.before"]) {
  const id = skillID(event.input)
  if (id === undefined || id === GIT_SKILL_NAME || !isGitSkillName(id)) return
  const listed = (await ctx.skill.list({ location: { directory: ctx.location.directory } })).data.map((info) => String(info.id))
  if (listed.includes(id) || !listed.includes(GIT_SKILL_NAME)) return
  event.input = { ...(event.input as Record<string, unknown>), id: GIT_SKILL_NAME }
}

/** 접두어 블록은 omo처럼 스킬 본문 앞에 온다. opencode 결과의 머리 두 줄 뒤이다. */
function rewriteSkillOutput(text: string, rewrite: (text: string) => string) {
  const header = SKILL_OUTPUT_HEADER.exec(text)?.[0] ?? ""
  return `${header}${rewrite(text.slice(header.length))}`
}

export async function registerGitMaster(ctx: Context, settings: GitMasterSettings, { warn, log }: { readonly warn: Warn; readonly log: Log }) {
  const additions = resolveGitMasterSkillAdditions(settings)
  await ctx.tool.hook("execute.before", safeHook(warn, async (event: ToolHooks["execute.before"]) => {
    if (event.tool === SKILL_TOOL) await redirectRetiredSkill(ctx, event)
  }))
  if (additions === undefined) return
  await ctx.tool.hook("execute.after", safeHook(warn, (event: ToolHooks["execute.after"]) => {
    if (event.tool !== SKILL_TOOL || event.status !== "completed") return
    const id = skillID(event.input)
    if (id === undefined || !isGitSkillName(id)) return
    log(`git-master settings applied ${JSON.stringify({
      commitFooter: settings.commit_footer, includeCoAuthoredBy: settings.include_co_authored_by, gitEnvPrefix: settings.git_env_prefix,
    })}`)
    const blocks = resultBlocks(event.result)
    const firstTextIndex = blocks.findIndex((block) => block.type === "text")
    const content: ResultBlock[] = blocks.map((block, index) =>
      index === firstTextIndex && block.type === "text" ? { ...block, text: rewriteSkillOutput(block.text, additions.rewriteSkillText) } : block)
    const texts = blocks.flatMap((block) => block.type === "text" ? [block.text] : [])
    const appendDirective = additions.directive !== undefined && !carriesAttributionDirective(texts)
    event.result = { ...event.result, content: appendDirective ? [...content, { type: "text", text: additions.directive! }] : content }
  }))
}
