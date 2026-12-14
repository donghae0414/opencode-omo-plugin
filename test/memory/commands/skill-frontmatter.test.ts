import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import {
  repairMissingSkillNameFrontmatter,
  setSkillFrontmatterField,
} from "../../../src/memory/commands/skill-frontmatter.ts"
import { fixture, tempRoot, writeRepo } from "./fixture.ts"

const NAMELESS = "---\ndescription: Example\n---\nBody\n"

describe("skill name repair", () => {
  it("/doctor repairs a nested skill but keeps named and out-of-scope files unchanged", async () => {
    // 주어진 상태: 저장소에 이름이 없거나 이미 있는 스킬과 검사 범위 밖의 파일이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const skill = "skills/nested/my skill/SKILL.md"
    const repaired = writeRepo(paths.repo, skill, NAMELESS)
    const unchanged = [
      ["skills/named/SKILL.md", "---\nname: custom\ndescription: Example\n---\nBody\n"],
      ["skills/other/notes.md", NAMELESS],
      ["skills/node_modules/excluded/SKILL.md", NAMELESS],
      ["skills/.git/excluded/SKILL.md", NAMELESS],
      ["notes/excluded/SKILL.md", NAMELESS],
    ] as const
    for (const [path, content] of unchanged) writeRepo(paths.repo, path, content)
    const external = writeRepo(tempRoot(), "outside/SKILL.md", NAMELESS)
    symlinkSync(external, join(paths.repo, "skills", "SKILL.md"))

    // 실행: doctor가 스킬을 검사하고 고친다.
    const { message } = await command("doctor")

    // 확인: 스킬의 첫 필드에 디렉터리 이름을 쓰고 고친 파일을 표시한다.
    expect(readFileSync(repaired, "utf8")).toBe('---\nname: "my skill"\ndescription: Example\n---\nBody\n')
    expect(message).toContain(skill)
    for (const [path, content] of unchanged) expect(readFileSync(join(paths.repo, path), "utf8")).toBe(content)
    expect(readFileSync(external, "utf8")).toBe(NAMELESS)
  })

  it("/memfs repair replaces a blank name in place and reinstalls the missing pre-commit hook", async () => {
    // 주어진 상태: 이름이 비어 있고 pre-commit 훅이 없다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const skill = writeRepo(paths.repo, "skills/review/SKILL.md", "---\ndescription: Example\nname:   \n---\nBody\n")
    const broken = writeRepo(paths.repo, "skills/broken/SKILL.md", "# No frontmatter\n")
    const hook = join(paths.repo, ".git", "hooks", "pre-commit")
    rmSync(hook)

    // 실행: repair를 실행한다.
    const { message } = await command("memfs", "repair")

    // 확인: 기존 필드 위치와 본문을 보존하고 누락된 훅을 복원한다.
    expect(readFileSync(skill, "utf8")).toBe("---\ndescription: Example\nname: review\n---\nBody\n")
    expect(message).toContain("skills/review/SKILL.md")
    expect(message).toContain("skills/broken/SKILL.md")
    expect(message).toContain("missing YAML frontmatter")
    expect(readFileSync(broken, "utf8")).toBe("# No frontmatter\n")
    expect(existsSync(hook)).toBe(true)
  })

  it("does not scan when the skills directory is absent", async () => {
    // 주어진 상태: 저장소에 skills 디렉터리가 없다.
    const root = tempRoot()

    // 실행: 이름 수리를 실행한다.
    const result = await repairMissingSkillNameFrontmatter(root)

    // 확인: 검사하거나 건너뛴 파일이 없다.
    expect(result).toEqual({ scanned: 0, repaired: [], skipped: [] })
  })
})

describe("setSkillFrontmatterField", () => {
  it.each([
    ["LF body", "name: x\ndescription: 'old'", "# Skill\n\n---\n\nTail line.\n", "\n", "name: x\ndescription: replacement"],
    ["folded value", "description: first\n  continued\nlicense: MIT", "Body\n", "\n", "description: replacement\nlicense: MIT"],
    ["CRLF body", "description: old", "one\r\ntwo\r\n", "\r\n", "description: replacement"],
    ["missing field", "name: x", "Body\n", "\n", "name: x\ndescription: replacement"],
  ])("updates %s without changing body bytes", (_label, fields, body, newline, expected) => {
    // 주어진 상태: 필드 형식과 줄바꿈이 정해진 문서가 있다.
    const content = `---${newline}${fields}${newline}---${newline}${body}`

    // 실행: description 필드를 다시 쓴다.
    const result = setSkillFrontmatterField(content, "description", "replacement")

    // 확인: 대상 필드만 바뀌고 본문의 바이트는 같다.
    expect(result.changed).toBe(true)
    expect(result.content).toBe(`---${newline}${expected}${newline}---${newline}${body}`)
  })

  it("preserves an already equivalent quoted value", () => {
    // 주어진 상태: 같은 값을 가진 인용 문자열이 이미 있다.
    const content = '---\nname: x\ndescription: "same"\n---\nBody\n'

    // 실행: 같은 값으로 설정한다.
    const result = setSkillFrontmatterField(content, "description", "same")

    // 확인: 파일을 다시 쓸 필요가 없다.
    expect(result).toEqual({ content, changed: false })
  })

  it("refuses a document without frontmatter", () => {
    // 주어진 상태: 본문만 있는 문서가 있다.
    const content = "# Document\n\nOnly a body.\n"

    // 실행: description 필드를 설정한다.
    const result = setSkillFrontmatterField(content, "description", "replacement")

    // 확인: 본문을 보존하고 거부 사유를 준다.
    expect(result).toEqual({ content, changed: false, reason: "missing YAML frontmatter" })
  })
})
