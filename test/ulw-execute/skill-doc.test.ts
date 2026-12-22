// ulw-execute 스킬 Phase 2의 Boulder 예시를 플러그인의 Boulder 읽기 경로로 검사한다. ulw-loop 스킬의 quality gate 예시 테스트
// (`test/ulw-loop/quality-gate-doc.test.ts`)와 같은 방법이다. 모델은 이 예시대로 `.opencode-omo/boulder.json`을 쓰고, 계속 진행 훅은
// `findContinuableBoulderWork`로 그 파일을 읽는다. 예시의 경로나 세션 접두어가 읽기 경로와 다르면 이 테스트가 실패한다.
import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { findContinuableBoulderWork } from "../../src/boulder/state.ts"

const SKILL_URL = new URL("../../skills/ulw-execute/SKILL.md", import.meta.url)
const SESSION = "ses_doc"

function extractBoulderSample(skill: string): string {
  const sectionStart = skill.indexOf("## Phase 2: Create or update Boulder state")
  if (sectionStart === -1) throw new Error("Expected the Phase 2 Boulder section")
  const sampleStart = skill.indexOf("```json", sectionStart)
  if (sampleStart === -1) throw new Error("Expected a JSON fence for the Boulder sample")
  const jsonStart = sampleStart + "```json".length
  const sampleEnd = skill.indexOf("```", jsonStart)
  if (sampleEnd === -1) throw new Error("Expected a closing fence for the Boulder sample")
  return skill.slice(jsonStart, sampleEnd)
}

let cwd: string
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ulw-execute-skill-doc-"))
})
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

describe("documented Boulder sample", () => {
  it("#given the Phase 2 example with its placeholders filled #when the plugin reads it #then this session's work is continuable", async () => {
    // given
    const sample = extractBoulderSample(await readFile(SKILL_URL, "utf8"))
      .replaceAll("<work-id>", "w1")
      .replaceAll("<plan-name>", "doc")
      .replaceAll("<session_id>", SESSION)
    const boulder = JSON.parse(sample) as { works: { w1: { active_plan: string } } }
    mkdirSync(join(cwd, ".opencode-omo"), { recursive: true })
    writeFileSync(join(cwd, ".opencode-omo", "boulder.json"), sample)
    const planPath = join(cwd, boulder.works.w1.active_plan)
    mkdirSync(join(planPath, ".."), { recursive: true })
    writeFileSync(planPath, "# doc\n\n## TODOs\n\n- [ ] 1. First task\n")

    // when
    const continuable = findContinuableBoulderWork(cwd, SESSION)

    // then
    expect(boulder.works.w1.active_plan.startsWith(".opencode-omo/plans/")).toBe(true)
    expect(continuable?.work.work_id).toBe("w1")
    expect(continuable?.planPath).toBe(planPath)
    expect(continuable?.checklist.total).toBe(1)
  })
})
