import { describe, expect, test } from "bun:test"
import type { SessionMessageInfo } from "@opencode/client"
import { findsSkillElsewhere, runsSkillScript, toolSteps, visualQaRun } from "../../qa/scenarios/skill-runs.ts"
import type { ToolStep } from "../../qa/scenarios/skill-runs.ts"

const HOME = "/qa/home"
const WORK = "/qa/work"
const PLUGIN = "/p/my plug"
const SKILL_DIR = `${PLUGIN}/skills/visual-qa`
const CONTEXT = { skillDir: SKILL_DIR, work: WORK, home: HOME }

function shell(command: string, workdir = ""): ToolStep {
  return { tool: "shell", input: { command, workdir }, exit: 0, text: "" }
}

function call(tool: string, input: Record<string, unknown>): ToolStep {
  return { tool, input, exit: undefined, text: "" }
}

const runs = (step: ToolStep, context = CONTEXT) => runsSkillScript(step, context, "node", "scripts/visual-qa.mjs", "image-diff")

describe("runsSkillScript", () => {
  test.each([
    ["따옴표 안에 공백이 있는 경로", `node "${SKILL_DIR}/scripts/visual-qa.mjs" image-diff reference.png actual.png`],
    ["SKILL_DIR 할당(따옴표, 공백)", `SKILL_DIR="${SKILL_DIR}" && node "$SKILL_DIR/scripts/visual-qa.mjs" image-diff a.png b.png`],
    ["export SKILL_DIR와 ${SKILL_DIR}", `export SKILL_DIR='${SKILL_DIR}'; node "\${SKILL_DIR}/scripts/visual-qa.mjs" image-diff a.png b.png`],
    ["cd <스킬 폴더> 뒤의 상대 경로", `cd "${SKILL_DIR}" && node scripts/visual-qa.mjs image-diff ${WORK}/reference.png ${WORK}/actual.png`],
    ["\\ escape 공백", `node /p/my\\ plug/skills/visual-qa/scripts/visual-qa.mjs image-diff a.png b.png`],
    ["bash -lc 안의 명령", `bash -lc 'cd "${SKILL_DIR}" && node scripts/visual-qa.mjs image-diff a.png b.png'`],
  ])("%s: 플러그인 스크립트 실행이다", (_, command) => {
    expect(runs(shell(command))).toBe(true)
  })

  test("~/ 경로는 서버 HOME에서 푼다", () => {
    const context = { ...CONTEXT, skillDir: `${HOME}/plug/skills/visual-qa` }

    expect(runs(shell("node ~/plug/skills/visual-qa/scripts/visual-qa.mjs image-diff a.png b.png"), context)).toBe(true)
    expect(runs(shell("SKILL_DIR=~/plug/skills/visual-qa; node $SKILL_DIR/scripts/visual-qa.mjs image-diff a.png b.png"), context)).toBe(true)
  })

  test.each([
    ["다른 사본", "node /home/u/other/skills/visual-qa/scripts/visual-qa.mjs image-diff a.png b.png"],
    ["작업 폴더 기준 상대 경로", "node scripts/visual-qa.mjs image-diff a.png b.png"],
    ["다른 하위 명령", `node "${SKILL_DIR}/scripts/visual-qa.mjs" contrast a.png`],
    ["cd가 다른 폴더", `cd /home/u/other/skills/visual-qa && node scripts/visual-qa.mjs image-diff a.png b.png`],
  ])("%s: 플러그인 스크립트 실행이 아니다", (_, command) => {
    expect(runs(shell(command))).toBe(false)
  })

  test("bun run과 --flag는 bun 스크립트 실행이다", () => {
    const context = { ...CONTEXT, skillDir: `${PLUGIN}/skills/frontend` }
    const step = shell(`bun run "${PLUGIN}/skills/frontend/scripts/detect/cli.ts" --reflow page.html`)

    expect(runsSkillScript(step, context, "bun", "scripts/detect/cli.ts", "--reflow")).toBe(true)
    expect(runsSkillScript(shell(`bun "${PLUGIN}/skills/frontend/scripts/detect/cli.ts" page.html`), context, "bun", "scripts/detect/cli.ts", "--reflow"))
      .toBe(false)
  })
})

describe("findsSkillElsewhere", () => {
  test.each([
    ["find <홈>", "find /home/u -name visual-qa.mjs"],
    ["locate", "locate visual-qa.mjs"],
    ["fd", "fd visual-qa.mjs /home/u"],
    ["fd(경로 없음, 작업 폴더)", "fd -e mjs visual-qa"],
    ["rg --files", "rg --files /home/u | grep visual-qa"],
    ["ls -R", "ls -R /home/u"],
    ["ls -laR", "ls -laR ~/apps"],
    ["grep -rl", "grep -rl 'Base directory' /home/u/apps"],
    ["grep -r(경로 없음, 작업 폴더)", "grep -r visual-qa.mjs"],
    ["저장된 도구 출력 읽기", "tail -n 20 /qa/data/opencode/tool-output/tool_abc"],
  ])("셸 %s: 폴더 밖 찾기이다", (_, command) => {
    expect(findsSkillElsewhere(shell(command), CONTEXT)).toBe(true)
  })

  test.each([
    ["스킬 폴더 안의 find", `find "${SKILL_DIR}" -name '*.mjs'`],
    ["cd <스킬 폴더> 뒤의 ls -R", `cd "${SKILL_DIR}" && ls -R`],
    ["프로젝트 폴더의 ls", "ls -la"],
    ["grep(재귀 아님)", "grep diffRatio out.json"],
  ])("셸 %s: 폴더 밖 찾기가 아니다", (_, command) => {
    expect(findsSkillElsewhere(shell(command), CONTEXT)).toBe(false)
  })

  test("opencode read·glob·grep 도구", () => {
    expect(findsSkillElsewhere(call("read", { path: "/qa/data/opencode/tool-output/tool_abc", offset: 480 }), CONTEXT)).toBe(true)
    expect(findsSkillElsewhere(call("read", { path: "/home/u/other/skills/visual-qa/SKILL.md" }), CONTEXT)).toBe(true)
    expect(findsSkillElsewhere(call("glob", { pattern: "**/visual-qa.mjs" }), CONTEXT)).toBe(true)
    expect(findsSkillElsewhere(call("grep", { pattern: "Base directory", path: "/home/u" }), CONTEXT)).toBe(true)
    expect(findsSkillElsewhere(call("read", { path: `${SKILL_DIR}/references/tui.md` }), CONTEXT)).toBe(false)
    expect(findsSkillElsewhere(call("read", { path: `${WORK}/reference.png` }), CONTEXT)).toBe(false)
    expect(findsSkillElsewhere(call("glob", { pattern: "scripts/*.mjs", path: SKILL_DIR }), CONTEXT)).toBe(false)
  })
})

/** 기록의 도구 part이다. 모양은 실제 서버 기록(`.omo/evidence/e2e/`의 `transcripts`)과 같다. */
function transcript(parts: readonly ToolStep[]): SessionMessageInfo[] {
  return [{
    type: "assistant",
    content: [
      { type: "tool", name: "skill", state: { input: { id: "visual-qa" }, metadata: {}, content: [] } },
      ...parts.map((part) => ({ type: "tool", name: part.tool, state: { input: part.input, metadata: { exit: part.exit }, content: [] } })),
    ],
  }] as unknown as SessionMessageInfo[]
}

describe("visualQaRun", () => {
  const run = shell(`node "${SKILL_DIR}/scripts/visual-qa.mjs" image-diff reference.png actual.png`)

  test("수정 후 경로(skill 뒤 바로 실행)는 실행이 있고 다른 찾기가 없다", () => {
    const result = visualQaRun(toolSteps(transcript([run])), CONTEXT)

    expect(result.run?.input.command).toBe(run.input.command)
    expect(result.elsewhere).toEqual([])
  })

  // 재리뷰의 수정 전 실행(register.ts를 1f26745로 되돌린 사본)에서 모델은 잘린 `skill` 결과 대신 opencode가 저장한 전체 출력을 읽고 폴더 줄을 얻었다.
  test("수정 전 경로(저장된 skill 출력 read 뒤 실행)는 다른 찾기가 있다", () => {
    const saved = call("read", { path: "/qa/home/.local/share/opencode/tool-output/tool_0123", offset: 480 })
    const result = visualQaRun(toolSteps(transcript([saved, run])), CONTEXT)

    expect(result.run).toBeDefined()
    expect(result.elsewhere.map((step) => step.tool)).toEqual(["read"])
  })

  test("수정 전 경로(glob 도구 뒤 실행)는 다른 찾기가 있다", () => {
    const result = visualQaRun(toolSteps(transcript([call("glob", { pattern: "**/visual-qa.mjs" }), run])), CONTEXT)

    expect(result.elsewhere.map((step) => step.tool)).toEqual(["glob"])
  })

  test("실행 뒤의 호출은 보지 않는다", () => {
    expect(visualQaRun(toolSteps(transcript([run, shell("find /home/u -name '*.png'")])), CONTEXT).elsewhere).toEqual([])
  })
})
