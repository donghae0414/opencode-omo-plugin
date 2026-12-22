import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"

type SkillEditor = Parameters<Parameters<Plugin.Context["skill"]["transform"]>[0]>[0]
type SkillInfo = Parameters<SkillEditor["add"]>[0]

export const BUNDLED_SKILLS = ["ast-grep", "ulw-loop", "ulw-plan", "ulw-execute", "ultrawork", "mass-ulw", "review-work"] as const

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/

// opencode의 스킬 파일 파서(core/src/config/plugin/skill-file.ts)처럼 id는 디렉터리 이름, 본문은 frontmatter 뒤이다.
// 번들 스킬의 frontmatter는 `key: value` 줄만 사용한다. 큰따옴표 값은 JSON 문자열이다.
export function readBundledSkill(id: string): SkillInfo {
  const path = fileURLToPath(new URL(`../../skills/${id}/SKILL.md`, import.meta.url))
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
    content: text.slice(match[0].length),
  } as SkillInfo
}

export async function registerBundledSkills(skill: Pick<Plugin.Context["skill"], "transform">) {
  const skills = BUNDLED_SKILLS.map(readBundledSkill)
  await skill.transform((editor) => {
    for (const info of skills) editor.add(info)
  })
}
