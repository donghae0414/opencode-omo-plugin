// omo packages/senpi-task/src/tools/task/skills.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진이 쓰는 스킬 로더를 옮겼다.
// buildSkillPrepend, ancestorAgentSkillDirs, uniqueDirs, searchDirs, skillBody 는 바꾸지 않았다.
// 원본 createFsSkillLoader 는 senpi 의 스킬 탐색(loadSkillsFromDir)과 skills-loader-core 의 출처·symlink 검사,
// 스킬 이름 별칭을 쓴다. 이 플러그인에는 senpi 가 없으므로 이 복사본은 각 검색 디렉터리에서
// <이름>/SKILL.md 와 <이름>.md 만 찾는다(원본 directSkill 과 같은 순서). 결정 Q8 의 opencode 스킬 디렉터리는 PR 2 에서 연결한다.
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

// 원본 import: "@oh-my-opencode/utils/home-directory". 이 플러그인 안의 같은 코드 복사본을 가리키게 바꾸었다.
import { userHomeDir } from "../../../../memory/core/identity/home-directory"
import type { LoadedSkill, SkillLoader, SkillResolution } from "./types"

export type FsSkillLoaderOptions = {
  readonly homeDir?: string
  readonly agentDir?: string
  readonly extraDirs?: readonly string[]
  /**
   * omo#15455: false under the engine's `contextFiles.agentDirOnly`: no `~/.agents/skills`, and the ancestor
   * `.agents/skills` walk stops below the home directory. Default true.
   */
  readonly includeHomeSkills?: boolean
}

// v1 load_skills contract: wrap each resolved SKILL.md in a named block and place it before the
// prompt. Empty input leaves the prompt untouched.
export function buildSkillPrepend(skills: readonly LoadedSkill[], prompt: string): string {
  if (skills.length === 0) return prompt
  const block = skills
    .map((skill) => {
      if (skill.location === undefined) return `<skill name="${skill.name}">\n${skill.content}\n</skill>`
      return [
        `<skill name="${skill.name}" location="${skill.location}">`,
        `References are relative to ${dirname(skill.location)}.`,
        "",
        skill.content,
        "</skill>",
      ].join("\n")
    })
    .join("\n\n")
  return `${block}\n\n${prompt}`
}

function ancestorAgentSkillDirs(cwd: string, stopBefore: string | undefined): readonly string[] {
  const dirs: string[] = []
  let current = resolve(cwd)
  while (true) {
    if (current === stopBefore) return dirs
    dirs.push(join(current, ".agents", "skills"))
    if (existsSync(join(current, ".git"))) return dirs
    const parent = dirname(current)
    if (parent === current) return dirs
    current = parent
  }
}

function uniqueDirs(dirs: readonly string[]): readonly string[] {
  return [...new Set(dirs.map((dir) => resolve(dir)))]
}

function searchDirs(
  cwd: string,
  home: string,
  agentDir: string,
  extraDirs: readonly string[],
  includeHomeSkills: boolean,
): readonly string[] {
  return uniqueDirs([
    join(cwd, ".senpi", "skills"),
    ...ancestorAgentSkillDirs(cwd, includeHomeSkills ? undefined : resolve(home)),
    join(cwd, ".pi", "skills"),
    join(agentDir, "skills"),
    ...(includeHomeSkills ? [join(home, ".agents", "skills")] : []),
    ...extraDirs,
  ])
}

function skillBody(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n")
  if (!normalized.startsWith("---\n")) return raw
  const closing = normalized.indexOf("\n---", 4)
  if (closing < 0) return raw
  return normalized
    .slice(closing + 4)
    .replace(/^\n/, "")
    .trim()
}

function directSkill(name: string, dir: string): LoadedSkill | undefined {
  const candidates = [join(dir, name, "SKILL.md"), join(dir, `${name}.md`)]
  const path = candidates.find(existsSync)
  return path === undefined ? undefined : { name, content: skillBody(readFileSync(path, "utf8")), location: path }
}

export function createFsSkillLoader(options: FsSkillLoaderOptions = {}): SkillLoader {
  const home = options.homeDir ?? userHomeDir()
  const agentDir = options.agentDir ?? join(home, ".senpi", "agent")
  const extraDirs = options.extraDirs ?? []
  const includeHomeSkills = options.includeHomeSkills ?? true
  return (names, cwd): SkillResolution => {
    const dirs = searchDirs(cwd, home, agentDir, extraDirs, includeHomeSkills)
    const skills: LoadedSkill[] = []
    const missing: string[] = []
    const rejected: { name: string; reason: string }[] = []
    for (const name of names) {
      let skill: LoadedSkill | undefined
      if (/^[a-z0-9-]+$/.test(name)) {
        for (const dir of dirs) {
          try {
            skill = directSkill(name, dir)
          } catch (error) {
            if (error instanceof Error) rejected.push({ name, reason: error.message })
          }
          if (skill !== undefined) break
        }
      }
      if (skill === undefined && !rejected.some((entry) => entry.name === name)) missing.push(name)
      else if (skill !== undefined) skills.push(skill)
    }
    return {
      prepend: buildSkillPrepend(skills, ""),
      resolved: skills.map((skill) => skill.name),
      missing,
      skills,
      rejected: rejected.filter((entry) => !skills.some((skill) => skill.name === entry.name)),
    }
  }
}
