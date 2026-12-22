import { expect, test } from "bun:test"
import { readSettings } from "../../src/options.ts"
import { BUNDLED_SKILLS, registerBundledSkills, registerSkillAllowList } from "../../src/skills/register.ts"
import type { SkillFilter } from "../../src/skills/register.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

type Skill = Parameters<Parameters<Parameters<ReturnType<typeof createFakeServerContext>["context"]["skill"]["transform"]>[0]>[0]["add"]>[0]

// 실측(실제 opencode serve, 플러그인 기본 설정의 skill.list): opencode 내장 스킬 `opencode`와 `report`는 플러그인보다 먼저 들어오고,
// 프로젝트 스킬(`.opencode/skills/<이름>/SKILL.md`)은 플러그인보다 나중에 들어온다(`core/src/plugin/internal.ts`의 `pre`·`post`).
function skill(id: string) {
  return { id, name: id, description: id, path: `/skills/${id}/SKILL.md`, content: id } as Skill
}

function filter(options: Record<string, unknown>) {
  const problems: string[] = []
  return { skills: readSettings(options, (problem) => problems.push(problem)).skills, problems }
}

async function registered(skills: SkillFilter) {
  const host = createFakeServerContext()
  await host.context.skill.transform((editor) => {
    for (const id of ["opencode", "report"]) editor.add(skill(id))
  })
  await registerBundledSkills(host.context.skill, skills)
  const hidden = await registerSkillAllowList(host.context, skills, (error) => { throw error })
  await host.context.skill.transform((editor) => {
    for (const id of ["probe-user", "probe-other"]) editor.add(skill(id))
  })
  await host.deliver({ type: "skill.updated", data: {} } as Parameters<typeof host.deliver>[0])
  return { ids: host.skills().map((info) => String(info.id)).sort(), hidden: hidden().map((info) => String(info.id)).sort() }
}

test("disabled_skills trims names, drops empty ones and reads git-master as git", () => {
  const { skills, problems } = filter({ disabled_skills: [" review-work ", "", "git-master"] })
  expect(problems).toEqual([])
  expect([...skills.disabled]).toEqual(["review-work", "git"])
  expect(skills.allowed).toBeUndefined()
})

test("enabled_skills minus disabled_skills is the allow-list, and an empty enabled_skills allows nothing", () => {
  expect([...filter({ enabled_skills: ["ultrawork", "ulw-plan"], disabled_skills: ["ulw-plan"] }).skills.allowed ?? []]).toEqual(["ultrawork"])
  expect(filter({ enabled_skills: [] }).skills.allowed?.size).toBe(0)
})

test("a malformed skill list is reported and read as unset", () => {
  const { skills, problems } = filter({ disabled_skills: "ulw-plan", enabled_skills: { ultrawork: true } })
  expect(problems).toEqual([
    'option "disabled_skills" must be an array of skill names like ["review-work"]',
    'option "enabled_skills" must be an array of skill names like ["review-work"]',
  ])
  expect(skills.disabled.size).toBe(0)
  expect(skills.allowed).toBeUndefined()
})

test("without enabled_skills, disabled_skills hides only the bundled skills it names", async () => {
  const { ids, hidden } = await registered(filter({ disabled_skills: ["review-work", "probe-user", "opencode"] }).skills)
  expect(ids).toEqual(["opencode", "probe-other", "probe-user", "report", ...BUNDLED_SKILLS.filter((id) => id !== "review-work")].sort())
  expect(hidden).toEqual([])
})

test("enabled_skills removes every other skill, including built-in and later project skills, and keeps them for load_skills", async () => {
  const { ids, hidden } = await registered(filter({ enabled_skills: ["ultrawork", "ulw-plan", "probe-user"], disabled_skills: ["ulw-plan"] }).skills)
  expect(ids).toEqual(["probe-user", "ultrawork"])
  expect(hidden).toEqual(["opencode", "probe-other", "report"])
})

test("one failed skill.list does not stop the allow-list from removing later skills", async () => {
  const host = createFakeServerContext()
  const warnings: unknown[] = []
  let failures = 1
  const list = host.context.skill.list
  const flaky = {
    ...host.context.skill,
    list: async (...args: Parameters<typeof list>) => {
      if (failures-- > 0) throw new Error("skill.list failed once")
      return list(...args)
    },
  }
  const { skills } = filter({ enabled_skills: ["ultrawork"] })
  await registerBundledSkills(host.context.skill, skills)
  await registerSkillAllowList({ ...host.context, skill: flaky }, skills, (error) => { warnings.push(error) })
  await host.context.skill.transform((editor) => editor.add(skill("probe-user")))
  await host.deliver({ type: "skill.updated", data: {} } as Parameters<typeof host.deliver>[0])
  expect(warnings.map(String)).toEqual(["Error: skill.list failed once"])
  expect(host.skills().map((info) => String(info.id))).toEqual(["ultrawork"])
})

test("an empty enabled_skills lists no skill", async () => {
  const { ids, hidden } = await registered(filter({ enabled_skills: [] }).skills)
  expect(ids).toEqual([])
  expect(hidden).toEqual(["opencode", "probe-other", "probe-user", "report"])
})
