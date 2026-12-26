// task 도구들의 테스트가 같이 쓰는 어댑터 fixture이다. 실제 어댑터(createOpencodeTaskManager)와 ControlledRunner 세션 포트를 쓴다.
// ControlledRunner는 실제 opencode serve에서 관찰한 세션 동작을 따른다(test/workflow/engine/dag/__fixtures__/controlled-runner.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TaskToolDeps } from "../../src/task/execute"
import type { OwnerProcessView } from "../../src/workflow/engine/lifecycle/owner-process"
import { createOpencodeTaskManager } from "../../src/workflow/adapter/task-manager"
import type { OpencodeTaskManagerDeps } from "../../src/workflow/adapter/types"
import { createFsSkillLoader } from "../../src/workflow/engine/tools/task/skills"
import { ControlledRunner } from "../workflow/engine/dag/__fixtures__/controlled-runner"
import { pauseDeps } from "../workflow/runtime/run-pause.test-support"

export const cleanup: (() => void)[] = []
/** 테스트 파일마다 `afterEach`에 건다. 공유 모듈은 한 번만 평가되므로 여기서 걸면 첫 파일에만 걸린다. */
export function closeFixtures() { for (const close of cleanup.splice(0)) close() }

export function fixture(options: {
  readonly concurrency?: number; readonly denied?: string; readonly agents?: OpencodeTaskManagerDeps["agents"]
  readonly route?: OpencodeTaskManagerDeps["route"]; readonly ownerProcesses?: OwnerProcessView; readonly resumeChildren?: boolean
  readonly maxDepth?: number; readonly recordChanged?: OpencodeTaskManagerDeps["recordChanged"]
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "task-tool-"))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const skillDir = join(root, "skills", "probe-skill")
  mkdirSync(skillDir, { recursive: true })
  // 프로젝트 루트 표시이다. 스킬 탐색이 임시 디렉터리 위(실제 HOME)의 `.agents/skills`를 읽지 않게 한다.
  mkdirSync(join(root, ".git"))
  writeFileSync(join(skillDir, "SKILL.md"), "---\nname: probe-skill\n---\nPROBE SKILL BODY")
  const sessions = new ControlledRunner()
  const route: OpencodeTaskManagerDeps["route"] = options.route ?? (async (spec) => ({
    agent: spec.category ?? spec.subagent_type ?? "none", model: { providerID: "test", id: "model" }, prompt: spec.prompt,
  }))
  const pause = pauseDeps()
  // 같은 상태 디렉터리와 hold 기록으로 다시 열면 재시작이다.
  const reopen = () => {
    const opened = createOpencodeTaskManager({
      stateDir: join(root, "state"), sessions, defaultConcurrency: options.concurrency ?? 0, maxDepth: options.maxDepth ?? 1, resumeChildren: options.resumeChildren ?? true, agents: options.agents ?? {},
      warn: (error) => { throw error }, ...pause, route, ownerProcesses: options.ownerProcesses,
      recordChanged: options.recordChanged,
    })
    cleanup.unshift(() => opened.dispose())
    return opened
  }
  const manager = reopen()
  const asserted: string[] = []
  const warned: unknown[] = []
  const loader = createFsSkillLoader({ homeDir: root, catalog: [{ id: "probe-skill", name: "probe-skill", path: join(skillDir, "SKILL.md") }] })
  const deps: TaskToolDeps = {
    manager,
    loadSkills: async (names) => loader(names, root),
    async assertSpawn(target) {
      asserted.push(target)
      if (target === options.denied) throw new Error(`Subagent denied: ${target}`)
    },
    warn: (error) => { warned.push(error) },
  }
  const call = { sessionID: "parent", signal: new AbortController().signal }
  return { deps, call, sessions, asserted, warned, manager, reopen, stateDir: join(root, "state") }
}
