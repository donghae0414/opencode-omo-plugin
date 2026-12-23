import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { readBundledSkill } from "../../src/skills/register.ts"

const SKILLS = join(import.meta.dir, "../../skills")
const DESIGN = join(SKILLS, "frontend/references/design")

// opencode `core/src/tool-output.ts`의 `MAX_BYTES`이다. `skill` 결과는 이 길이에서 잘린다.
const TOOL_OUTPUT_MAX_BYTES = 50 * 1024

test("visual-qa 본문은 잘리는 한도 앞의 $SKILL_DIR 문장에 실제 스킬 폴더를 준다", () => {
  const skill = readBundledSkill("visual-qa")
  const directory = dirname(skill.path)
  const line = skill.content.split("\n").find((item) => item.includes("`$SKILL_DIR` is this skill's own directory"))

  expect(line).toContain(`\`${directory}\``)
  expect(Buffer.byteLength(skill.content.slice(0, skill.content.indexOf(directory) + directory.length))).toBeLessThan(TOOL_OUTPUT_MAX_BYTES)
})

// SKILL.md는 이 스크립트들을 `$SKILL_DIR` 또는 패턴으로만 가리킨다. import가 하나라도 풀리지 않으면 셸에서 돌린 스크립트가 깨진다.
test.each([
  ["frontend/scripts/detect/cli.ts", "bun"],
  ["frontend/scripts/perfection/check-draft-guard.ts", "bun"],
  ["visual-qa/scripts/visual-qa.mjs", "node"],
] as const)("%s의 import가 모두 풀린다", async (entry, target) => {
  const result = await Bun.build({ entrypoints: [join(SKILLS, entry)], target, throw: false })

  expect(result.logs.map((log) => String(log.message))).toEqual([])
  expect(result.success).toBe(true)
})

test("frontend design/_INDEX.md의 브랜드 목록(Layer B)은 design 폴더의 파일과 같다", () => {
  const index = readFileSync(join(DESIGN, "_INDEX.md"), "utf8")
  const layerB = index.slice(index.indexOf("## Layer B"), index.indexOf("### Mood-based shortcuts"))
  const brands = [...layerB.matchAll(/^\| `([\w.-]+\.md)` \|/gm)].map((match) => match[1]!)
  const files = readdirSync(DESIGN).filter((file) => file.endsWith(".md")).sort()
  const named = new Set([...index.matchAll(/`([\w.-]+\.md)`/g)].map((match) => match[1]!))
  // _INDEX.md가 이름으로 가리키지 않는 원문 파일이다(이 파일 자신, 다른 참고 문서가 부르는 파일).
  const unindexed = ["_INDEX.md", "print-paged-media.md", "react-dev-tooling-skill.md"].sort()

  expect(brands.length).toBe(Number(/^## Layer B — Design Systems \((\d+)\)$/m.exec(index)?.[1]))
  expect(brands.filter((brand) => !files.includes(brand))).toEqual([])
  expect(files.filter((file) => !named.has(file))).toEqual(unindexed)
})

// omowright 코드, senpi 전용 도구, eval 셀은 이 플러그인에 없다. senpi-parity가 원문대로 둔다고 한 `references/perfection/detect.md`와
// `references/behaviour-evidence.md`의 omowright 언급은 이 목록의 문구를 쓰지 않는다.
const SENPI_ONLY = ["loadOmowright", "connectPipe", "connectBrowserSkill", "connectCloakProfile", "tool.look_at", "tool.generate_image", "eval cell"]

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

test("visual-qa 전체와 frontend의 바꾼 문서에 senpi 전용 문구가 없다", () => {
  const files = [
    ...filesUnder(join(SKILLS, "visual-qa")),
    join(SKILLS, "frontend/SKILL.md"),
    join(DESIGN, "clone-from-url.md"),
    join(DESIGN, "_INDEX.md"),
  ]
  const left = files.flatMap((file) => {
    const text = readFileSync(file, "utf8")
    return SENPI_ONLY.filter((phrase) => text.includes(phrase)).map((phrase) => `${file.slice(SKILLS.length + 1)}: ${phrase}`)
  })

  expect(files.length).toBe(17)
  expect(left).toEqual([])
})
