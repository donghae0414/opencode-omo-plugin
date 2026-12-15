// senpi `omo-senpi/src/components/memory/commands/doctor.test.ts:606-850`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - opencode 명령 fixture로 영수증과 격리 실행을 검사한다.
import { describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fixture, NOW, PERSONA } from "./fixture"

describe("doctor receipts and quarantined runs", () => {
  const NOW_MS = NOW
  const HOUR_MS = 60 * 60_000

  async function writeReceipts(
    runtimeDir: string,
    lines: readonly Record<string, unknown>[],
    tail = "",
  ): Promise<void> {
    await mkdir(runtimeDir, { recursive: true })
    const base = { v: 1, host: "fixture-host", pid: 1 }
    await writeFile(
      join(runtimeDir, "receipts.jsonl"),
      `${lines.map((line) => JSON.stringify({ ...base, ...line })).join("\n")}\n${tail}`,
    )
  }

  function at(msBeforeNow: number): string {
    return new Date(NOW_MS - msBeforeNow).toISOString()
  }

  test("#given receipts for dream and reflection #when doctor runs #then each kind shows its newest terminal receipt and facts shows never", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    await writeReceipts(paths.runtime, [
      {
        at: at(72 * HOUR_MS),
        kind: "reflection",
        runId: "reflection-older",
        trigger: "step-count",
        event: "merged",
        generation: at(73 * HOUR_MS),
      },
      {
        at: at(48 * HOUR_MS),
        kind: "dream",
        runId: "dream-run-abcdef",
        trigger: "idle",
        event: "merged",
        generation: at(49 * HOUR_MS),
        sha: "abc123",
      },
      {
        at: at(HOUR_MS),
        kind: "reflection",
        runId: "reflection-newer",
        trigger: "step-count",
        event: "failed",
        generation: at(2 * HOUR_MS),
        reason: "validation_failed",
      },
      {
        at: at(60_000),
        kind: "dream",
        runId: "dream-run-next",
        trigger: "idle",
        event: "launched",
        generation: at(60_000),
      },
    ])

    const text = (await command("doctor")).message
    const report = JSON.parse((await command("doctor", "--json")).message)

    expect(text).toContain(
      "[ok] receipts: dream merged 2d ago (run dream-ru); reflection failed 1h ago (validation_failed); facts never",
    )
    expect(report.receipts).toEqual({
      dream: { event: "merged", at: at(48 * HOUR_MS), runId: "dream-run-abcdef", trigger: "idle", sha: "abc123" },
      reflection: {
        event: "failed",
        at: at(HOUR_MS),
        runId: "reflection-newer",
        trigger: "step-count",
        reason: "validation_failed",
      },
      facts: null,
    })
  })

  test("#given a run reconciliation quarantined #when doctor runs #then it is listed for manual disposal with its reason", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    const runDir = join(paths.reflection, "runs", "run-quarantined")
    await mkdir(runDir, { recursive: true })
    const record = {
      version: 1,
      runId: "run-quarantined",
      kind: "reflection",
      trigger: "step-count",
      generation: at(3 * HOUR_MS),
      reason: "ledger_unreadable",
      quarantinedAt: at(2 * HOUR_MS),
      evidence: ["final.json", "ledger.json"],
    }
    await writeFile(join(runDir, "quarantined.json"), JSON.stringify(record))

    const text = (await command("doctor")).message
    const report = JSON.parse((await command("doctor", "--json")).message)

    expect(text).toContain(`[warn] quarantined-runs: 1 run needs manual disposal: ${runDir} (ledger_unreadable)`)
    expect(report.quarantinedRuns).toEqual([
      {
        runId: "run-quarantined",
        reason: "ledger_unreadable",
        at: record.quarantinedAt,
        dir: runDir,
        evidence: record.evidence,
      },
    ])
    expect(report.level).toBe("warn")
  })

  test("#given a quarantine record whose evidence name holds a credential next to a quote #when doctor runs with --json #then the report still parses and the credential is masked", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    const runDir = join(paths.reflection, "runs", "run-quoted")
    await mkdir(runDir, { recursive: true })
    await writeFile(
      join(runDir, "quarantined.json"),
      JSON.stringify({
        version: 1,
        runId: "run-quoted",
        kind: "reflection",
        trigger: "step-count",
        generation: at(3 * HOUR_MS),
        reason: "ledger_unreadable",
        quarantinedAt: at(2 * HOUR_MS),
        evidence: ['notes/token=abc\\x"def.md', "ledger.json"],
      }),
    )

    const text = (await command("doctor", "--json")).message

    const report = JSON.parse(text)
    expect(report.quarantinedRuns[0].evidence).toEqual(['notes/***"def.md', "ledger.json"])
    expect(text).not.toContain("token=abc")
  })

  test("#given a receipts file ending in a partial line #when doctor runs #then the receipts check warns and counts the skipped line", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    await writeReceipts(
      paths.runtime,
      [{ at: at(HOUR_MS), kind: "facts", batchId: "batch-0001", trigger: "settle", event: "committed" }],
      '{"v":1,"at":"2026-10-06T11:59',
    )

    const text = (await command("doctor")).message

    expect(text).toContain(
      "[warn] receipts: dream never; reflection never; facts committed 1h ago (batch batch-00) (1 partial line skipped)",
    )
  })

  test("#given receipts, a quarantined run and projection omissions together #when doctor runs with --json #then one parsed report carries all three", async () => {
    const { paths, command, seedRepo } = await fixture({ projection: { max_entries_per_directory: 1, max_bytes: 0 } })
    await seedRepo({
      "system/persona.md": PERSONA,
      "reference/a.md": "---\ndescription: A\n---\na\n",
      "reference/b.md": "---\ndescription: B\n---\nb\n",
    })
    await writeReceipts(paths.runtime, [
      {
        at: at(HOUR_MS),
        kind: "reflection",
        runId: "reflection-run-1",
        trigger: "step-count",
        event: "merged",
        generation: at(2 * HOUR_MS),
        sha: "abc",
      },
    ])
    const runDir = join(paths.reflection, "runs", "run-quarantined")
    await mkdir(runDir, { recursive: true })
    await writeFile(
      join(runDir, "quarantined.json"),
      JSON.stringify({
        version: 1,
        runId: "run-quarantined",
        kind: "reflection",
        trigger: "step-count",
        generation: at(3 * HOUR_MS),
        reason: "ledger_unreadable",
        quarantinedAt: at(2 * HOUR_MS),
        evidence: ["ledger.json"],
      }),
    )

    const report = JSON.parse((await command("doctor", "--json")).message)

    expect(report.receipts.reflection).toMatchObject({ event: "merged", runId: "reflection-run-1" })
    expect(report.quarantinedRuns).toEqual([
      expect.objectContaining({ runId: "run-quarantined", reason: "ledger_unreadable" }),
    ])
    expect(report.checks).toContainEqual(
      expect.objectContaining({ name: "projection", level: "warn", detail: expect.stringMatching(/1 omitted/) }),
    )
  })

  test("#given a launch the reconciler recorded as interrupted #when doctor runs #then it is not a run needing manual disposal", async () => {
    const { paths, command, seedRepo } = await fixture()
    await seedRepo()
    const runDir = join(paths.reflection, "runs", "run-interrupted")
    await mkdir(runDir, { recursive: true })
    await writeFile(
      join(runDir, "abandoned.json"),
      JSON.stringify({
        version: 1,
        runId: "run-interrupted",
        abandonedAt: at(HOUR_MS),
        reason: "launch_interrupted",
        generation: at(2 * HOUR_MS),
        kind: "reflection",
        trigger: "step-count",
      }),
    )

    const text = (await command("doctor")).message

    expect(text).toContain("[ok] abandoned-runs: no abandoned runs")
  })
})
