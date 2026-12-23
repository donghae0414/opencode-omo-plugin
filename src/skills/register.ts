import { readFileSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { safeHook } from "../hooks.ts"

type SkillEditor = Parameters<Parameters<Plugin.Context["skill"]["transform"]>[0]>[0]
type SkillInfo = Parameters<SkillEditor["add"]>[0]

export const BUNDLED_SKILLS = ["ast-grep", "ulw-loop", "ulw-plan", "ulw-execute", "ultrawork", "mass-ulw", "review-work", "eval-integrity", "programming", "remove-ai-slops", "refactor", "git", "debugging", "data-scientist", "lsp-setup", "coding-agent-sessions", "frontend", "visual-qa"] as const

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/

// visual-qa 본문은 opencode 도구 출력 한도(50 KiB, `core/src/tool-output.ts`의 `MAX_BYTES`)보다 길다. 그래서 opencode가 `skill` 결과 끝에
// 붙이는 스킬 폴더 줄(`Base directory for this skill:`)은 항상 잘린다. 본문 16행의 이 문장에 실제 폴더를 넣으면 잘린 결과에도 폴더가 남는다.
const SKILL_DIR_SKILL = "visual-qa"
const SKILL_DIR_SENTENCE = "`$SKILL_DIR` is this skill's own directory (the folder containing this SKILL.md)"

function withSkillDir(id: string, content: string, directory: string): string {
  if (id !== SKILL_DIR_SKILL) return content
  if (!content.includes(SKILL_DIR_SENTENCE)) throw new Error(`bundled skill ${id} has no $SKILL_DIR sentence`)
  return content.replace(SKILL_DIR_SENTENCE, () => `\`$SKILL_DIR\` is this skill's own directory, \`${directory}\` (the folder containing this SKILL.md)`)
}

// opencode의 스킬 파일 파서(core/src/config/plugin/skill-file.ts)처럼 id는 디렉터리 이름, 본문은 frontmatter 뒤이다.
// 번들 스킬의 frontmatter는 `key: value` 줄만 사용한다. 큰따옴표 값은 JSON 문자열이다.
export function bundledSkillPath(id: string): string {
  return fileURLToPath(new URL(`../../skills/${id}/SKILL.md`, import.meta.url))
}

export function readBundledSkill(id: string): SkillInfo {
  const path = bundledSkillPath(id)
  const text = readFileSync(path, "utf8")
  const match = FRONTMATTER.exec(text)
  if (match === null) throw new Error(`bundled skill ${id} has no frontmatter`)
  const fields = new Map(match[1]!.split(/\r?\n/).flatMap((line) => {
    const field = /^([\w-]+):\s*(.*)$/.exec(line)
    if (field === null) return []
    const value = field[2]!
    return [[field[1]!, value.startsWith('"') ? JSON.parse(value) as string : value] as const]
  }))
  return {
    id,
    name: fields.get("name") ?? id,
    description: fields.get("description"),
    path,
    content: withSkillDir(id, text.slice(match[0].length), dirname(path)),
  } as SkillInfo
}

/**
 * omo `disabled_skills`와 `enabled_skills`이다. `disabled`는 플러그인 번들 스킬만 숨긴다. `allowed`(`enabled_skills`에서
 * `disabled_skills`를 뺀 목록)가 있으면 출처와 관계없이 모든 스킬 중 이 목록의 스킬만 남긴다(senpi `allowedSkills`).
 */
export type SkillFilter = {
  readonly disabled: ReadonlySet<string>
  readonly allowed?: ReadonlySet<string>
}

// omo `skills-loader-core/src/features/opencode-skill-loader/skill-name-aliases.ts`의 표이다. 이름을 바꾼 스킬의 옛 이름이다.
const SKILL_NAME_ALIASES: ReadonlyMap<string, string> = new Map([["git-master", "git"]])

export function resolveSkillAlias(name: string): string {
  return SKILL_NAME_ALIASES.get(name) ?? name
}

/** omo `bundled-skills/index.ts`처럼 `disabled_skills`에 있거나 허용 목록 밖의 번들 스킬은 등록하지 않는다. */
export function bundledSkillListed(filter: SkillFilter, id: string): boolean {
  return !filter.disabled.has(id) && (filter.allowed === undefined || filter.allowed.has(id))
}

export async function registerBundledSkills(skill: Pick<Plugin.Context["skill"], "transform">, filter: SkillFilter) {
  const skills = BUNDLED_SKILLS.filter((id) => bundledSkillListed(filter, id)).map(readBundledSkill)
  await skill.transform((editor) => {
    for (const info of skills) editor.add(info)
  })
}

type AllowListContext = {
  readonly skill: Pick<Plugin.Context["skill"], "transform" | "list">
  readonly event: Pick<Plugin.Context["event"], "subscribe">
  readonly location: { readonly directory: string }
}

/**
 * senpi `allowedSkills`처럼 `enabled_skills`가 있으면 출처와 관계없이 허용 목록 밖의 스킬을 목록에서 뺀다. 돌려주는 함수는 뺀
 * 스킬이다. omo의 task 스킬 로더는 스킬 폴더를 직접 찾으므로(`senpi-task/src/tools/task/skills.ts`) `load_skills`는 이 스킬도
 * 싣는다.
 *
 * opencode는 등록 순서대로 모든 transform을 다시 적용해서 목록을 만든다(`core/src/state.ts`). 사용자·프로젝트 스킬과 MCP 스킬은
 * 이 플러그인 뒤에서 들어온다(`core/src/plugin/internal.ts`의 `post`). 플러그인마다 편집기를 따로 감싸므로
 * (`core/src/plugin/host.ts`의 `skill`) 뒤의 `add`를 가로채지 못한다. 그래서 목록이 바뀔 때(`skill.updated`) 허용 목록 밖의
 * 스킬이 남아 있으면 지우는 transform을 다시 등록해서 마지막에 둔다.
 *
 * opencode는 플러그인 setup을 위치(디렉터리)마다 따로 실행하고, 스킬 목록도 위치마다 따로 둔다(`core/src/plugin.ts`와
 * `core/src/skill.ts`의 `node`가 location node이다). 그래서 돌려주는 목록과 `moveLast`가 보는 목록은 `ctx.location` 한 디렉터리의 것이다.
 * 한 서버의 다른 디렉터리는 자기 목록을 따로 가진다(E2E E174).
 */
export async function registerSkillAllowList(ctx: AllowListContext, filter: SkillFilter, warn: (error: unknown) => void) {
  const allowed = filter.allowed
  if (allowed === undefined) return () => []
  let hidden: SkillInfo[] = []
  const remove = (editor: SkillEditor) => {
    hidden = editor.list().filter((info) => !allowed.has(info.id)) as SkillInfo[]
    for (const info of hidden) editor.remove(info.id)
  }
  let registration = await ctx.skill.transform(remove)
  const events = ctx.event.subscribe({ types: ["skill.updated"] })
  const moveLast = async () => {
    const listed = await ctx.skill.list({ location: { directory: ctx.location.directory } })
    if (listed.data.every((info) => allowed.has(info.id))) return
    const previous = registration
    registration = await ctx.skill.transform(remove)
    await previous.dispose()
  }
  // 한 번의 실패(목록 읽기, transform 등록, dispose)가 루프를 끝내지 않게 반복마다 따로 감싼다. 끝내면 그 뒤에 들어온 스킬이 허용 목록
  // 밖이어도 계속 보인다.
  const step = safeHook(warn, moveLast)
  void safeHook(warn, async () => {
    await step()
    for await (const _ of events) await step()
  })()
  return () => hidden
}
