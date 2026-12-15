// senpi `omo-senpi/src/components/memory/commands/doctor.test.ts:321-415`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - opencode 명령 fixture로 reflection 상태 검사를 실행한다.
import { describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fixture, NOW, writeRepo } from "./fixture"

async function seedReflectionFailureStreak(reflection: string, at: number): Promise<void> {
  for (const id of [1, 2, 3]) {
    const runId = `reflection-run-${id}`
    writeRepo(reflection, `completions/${runId}.json`, JSON.stringify({
      runId,
      outcome: "failed",
      reason: "spawn_failed",
      detail: "Model not found",
      finishedAt: new Date(at + id * 1000).toISOString(),
      delivery: { status: "consumed" },
    }))
  }
}

describe("doctor reflection worktrees, abandoned runs and health", () => {
  test("#given automatic reflection is parked #when doctor runs #then reflection health reports the pause and the manual retry", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    await seedReflectionFailureStreak(paths.reflection, NOW - 60 * 60_000)
    await mkdir(paths.reflection, { recursive: true })
    await writeFile(
      join(paths.reflection, "park.json"),
      JSON.stringify({
        version: 1,
        streak: 3,
        parkedAt: new Date(NOW - 60 * 60_000).toISOString(),
        lastFailure: {
          runId: "run-3",
          at: new Date(NOW - 60 * 60_000).toISOString(),
          fingerprint: "spawn_failed:Model not found",
          retryable: false,
          reason: "spawn_failed",
          detail: "Model not found",
        },
      }),
    )

    const text = (await command("doctor")).message

    expect(text).toContain("[warn] reflection-health")
    expect(text).toContain("automatic reflection paused since")
    expect(text).toContain("next probe")
    expect(text).toContain("/reflect")
  })

  test("#given a failure streak one hour before the injected now #when doctor runs #then reflection health warns with the live streak", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    await seedReflectionFailureStreak(paths.reflection, NOW - 60 * 60_000)

    const text = (await command("doctor")).message

    expect(text).toContain("[warn] reflection-health")
    expect(text).toContain("streak 3")
  })

  test("#given the same streak shifted past the seven-day stale window #when doctor runs #then reflection health reads ok with a retired streak", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    const eightDaysBefore = NOW - 8 * 24 * 60 * 60_000
    await seedReflectionFailureStreak(paths.reflection, eightDaysBefore)

    const text = (await command("doctor")).message

    expect(text).toContain("[ok] reflection-health")
    expect(text).toContain("streak 0")
  })

  test("#given an abandoned reservation run #when doctor runs #then manual-disposal paths are reported", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    const runDir = join(paths.reflection, "runs", "run-abandoned")
    await mkdir(runDir, { recursive: true })
    await writeFile(
      join(runDir, "abandoned.json"),
      `${JSON.stringify({
        version: 1,
        runId: "run-abandoned",
        outcome: "abandoned_unknown",
        abandonedAt: "2026-08-10T00:00:00.000Z",
      })}\n`,
    )

    const text = (await command("doctor")).message

    expect(text).toContain("[warn] abandoned-runs")
    expect(text).toContain(runDir)
  })

  test("#given an unregistered worktree directory #when doctor runs #then the orphan is reported", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    await mkdir(join(paths.worktrees, "orphan-run"), { recursive: true })

    const text = (await command("doctor")).message

    expect(text).toContain("[warn] worktrees")
    expect(text).toContain("orphan-run")
  })
})
