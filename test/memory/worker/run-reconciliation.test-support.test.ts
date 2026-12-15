// senpi omo-senpi `components/memory/worker/run-reconciliation.test-support.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { afterEach, describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"

import { createNodeGitExec } from "../../../src/memory/core/git/exec"

import { cleanupReconciliationFixtures, PHASE_IDLE_MS, withinPhase } from "./run-reconciliation.test-support"

afterEach(cleanupReconciliationFixtures)

describe("withinPhase", () => {
  test("#given a phase parked on a promise that never settles #when the idle window passes #then it fails naming the phase", async () => {
    const parked = withinPhase("parked-phase", () => new Promise<never>(() => {}))

    expect(
      String(
        await parked.then(
          () => undefined,
          (error: unknown) => error,
        ),
      ),
    ).toContain("parked-phase stalled: no git progress")
  }, 30_000)

  test("#given one git process that outlasts the idle window #when the phase runs #then it is not reported stalled", async () => {
    // Git 자식은 감시 제한보다 오래 실행한다.
    const seconds = Math.ceil(PHASE_IDLE_MS / 1_000) + 1
    const exec = createNodeGitExec()

    const result = await withinPhase("slow-git", () =>
      exec.run(["-c", `alias.slow=!sleep ${seconds}`, "slow"], { cwd: tmpdir(), timeoutMs: 60_000 }),
    )

    expect(result.code).toBe(0)
  }, 60_000)

  test("#given a phase was entered #when git starts in the same tick #then that git counts as progress", async () => {
    // Git의 trace만으로 느린 단계가 계속 진행 중인지 확인한다.
    const seconds = Math.ceil(PHASE_IDLE_MS / 1_000) + 1
    const exited = Promise.withResolvers<number | null>()

    const phase = withinPhase("same-tick-git", () => exited.promise)
    const git = spawn("git", ["-c", `alias.slow=!sleep ${seconds}`, "slow"], {
      cwd: tmpdir(),
      stdio: "ignore",
      windowsHide: true,
    })
    git.on("exit", (code) => exited.resolve(code))

    expect(await phase).toBe(0)
  }, 60_000)

  test("#given a git process killed before it recorded its end #when the phase then parks #then it still fails naming the phase", async () => {
    // SIGKILL은 Git trace에 종료 이벤트를 남기지 않는다.
    const seconds = Math.ceil(PHASE_IDLE_MS / 1_000) + 1

    const parked = withinPhase("killed-git", async () => {
      const git = spawn("git", ["-c", `alias.slow=!echo ready; sleep ${seconds}`, "slow"], {
        cwd: tmpdir(),
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      })
      const ready = Promise.withResolvers<void>()
      const exited = Promise.withResolvers<void>()
      git.stdout.once("data", () => ready.resolve())
      git.on("exit", () => exited.resolve())
      await ready.promise
      git.kill("SIGKILL")
      await exited.promise
      return await new Promise<never>(() => {})
    })

    expect(
      String(
        await parked.then(
          () => undefined,
          (error: unknown) => error,
        ),
      ),
    ).toContain("killed-git stalled: no git progress")
  }, 60_000)

  test("#given the trace directory disappears mid-phase #when the watchdog checks #then the phase rejects with that error", async () => {
    const phase = withinPhase("vanished-trace", async () => {
      const dir = process.env.GIT_TRACE2_EVENT
      if (dir === undefined) throw new Error("expected an open git trace inside the phase")
      await rm(dir, { recursive: true, force: true })
      return await new Promise<never>(() => {})
    })

    expect(
      String(
        await phase.then(
          () => undefined,
          (error: unknown) => error,
        ),
      ),
    ).toContain("ENOENT")
  }, 30_000)
})
