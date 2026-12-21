// omo `packages/omo-codex/plugin/components/ulw-loop/test/quality-gate-doc.test.ts`(oh-my-openagent 573e7885f6)를 옮겼다. 바꾼 점:
// - 문서는 omo-senpi 스킬의 `references/full-workflow.md`이다. 그래서 예시 절 이름은 "`qualityGateJson` shape:"이고 검사 surface는
//   `omo-senpi`이다(`manualQa.by: "main-session"`, `gateReview.by: "category:deep"`).
// - 예시의 artifact 경로 `test/fixtures/artifacts/...`는 omo 컴포넌트 루트 기준이다. 이 저장소에서 그 fixture는
//   `test/ulw-loop/engine/fixtures/artifacts/`에 있다(엔진 테스트 이식과 같은 경로 변경). 그래서 그 접두어만 바꾸어 파일을 확인한다.
import { describe, expect, it } from "bun:test"
import { existsSync, statSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { validateQualityGate } from "../../src/ulw-loop/engine/quality-gate.js"

const FULL_WORKFLOW_URL = new URL("../../skills/ulw-loop/references/full-workflow.md", import.meta.url)
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url))
const OMO_FIXTURES = `${REPO_ROOT}test/fixtures/`
const FIXTURES = `${REPO_ROOT}test/ulw-loop/engine/fixtures/`
const fixturePath = (path: string) => (path.startsWith(OMO_FIXTURES) ? FIXTURES + path.slice(OMO_FIXTURES.length) : path)
const FS_OPTS = {
  repoRoot: REPO_ROOT,
  fs: { existsSync: (path: string) => existsSync(fixturePath(path)), statSync: (path: string) => statSync(fixturePath(path)) },
  reviewerSurface: "omo-senpi",
} as const

function extractQualityGateSample(workflow: string): unknown {
  const sectionStart = workflow.indexOf("`qualityGateJson` shape:")
  if (sectionStart === -1) throw new Error("Expected documented quality gate shape section")
  const sampleStart = workflow.indexOf("```json", sectionStart)
  if (sampleStart === -1) throw new Error("Expected JSON fence for documented quality gate sample")
  const jsonStart = sampleStart + "```json".length
  const sampleEnd = workflow.indexOf("```", jsonStart)
  if (sampleEnd === -1) throw new Error("Expected closing fence for documented quality gate sample")
  return JSON.parse(workflow.slice(jsonStart, sampleEnd))
}

describe("documented quality gate sample", () => {
  it("#given the workflow quality gate example #when validated with fs opts #then documented artifact paths exist", async () => {
    // given
    const workflow = await readFile(FULL_WORKFLOW_URL, "utf8")
    const parsed = extractQualityGateSample(workflow)

    // when
    const gate = validateQualityGate(parsed, FS_OPTS)

    // then
    expect(gate.manualQa.surfaceEvidence).toHaveLength(2)
    expect(gate.gateReview.recommendation).toBe("APPROVE")
  })
})
