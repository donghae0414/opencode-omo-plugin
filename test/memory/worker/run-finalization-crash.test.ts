// senpi omo-senpi `components/memory/worker/run-finalization-crash.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// oh-my-openagent 4cda6c98f2까지의 수정(469fed88d5)을 반영했다.
// 바꾼 점: pressure dream 전용 시나리오 두 개를 제외한다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { GitMemoryRepo } from "../../../src/memory/core/git/repo"
import { cleanupReflectionWorktree } from "../../../src/memory/core/reflection/worktree-integration"
import { createNodeGitExec } from "../../../src/memory/core/git/exec"
import { parseMemoryFile, renderMemoryFile } from "../../../src/memory/core/memfs/frontmatter"

import { finalizeRecordedOutcome } from "../../../src/memory/worker/run-finalization"
import { readReflectionCompletion } from "../../../src/memory/worker/completion-records"
import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"
import {
  cleanupFinalizationFixtures,
  finalizationFixture as fixture,
  runReceiptCount as receiptCount,
} from "./run-finalization.test-support"
import type { ReservationRunLedger } from "../../../src/memory/worker/reservation-run-ledger"

afterEach(cleanupFinalizationFixtures)

describe("reflection finalization crash recovery", () => {
  test("#given a secret-bearing tip with an oversized description #when finalized #then the note is dropped, nothing lands, and no exception escapes", async () => {
    const item = await fixture(false)
    const warnings: Readonly<Record<string, unknown>>[] = []
    const at = "2026-08-11T09:59:00.000Z"
    const park = {
      version: 1,
      streak: 1,
      firstFailureAt: at,
      parkedAt: at,
      lastFailure: { runId: "prior", fingerprint: "child_exit:prior", at, retryable: false, definitive: true },
    }
    await writeRunJsonAtomic(join(item.identity.paths.reflection, "park.json"), park)
    const priorPark = await item.store.readPark()
    expect(priorPark.streak).toBe(1)
    await writeFile(
      join(item.worktree.dir, "system/learned.md"),
      renderMemoryFile({ description: `${"summary ".repeat(139)}ending` }, "token=synthetic-fixture-value\n"),
    )
    // 완료를 판정할 때 자식이 만든 전체 Git 기록을 검사한다.
    const exec = createNodeGitExec()
    for (const argv of [
      ["add", "--", "system/learned.md"],
      [
        "-c",
        "user.name=Reflection Agent",
        "-c",
        "user.email=fixture@omo.local",
        "commit",
        "-m",
        "reflection expanded summary",
      ],
    ]) {
      const result = await exec.run(argv, { cwd: item.worktree.dir, timeoutMs: 30_000 })
      if (result.code !== 0) throw new Error(result.stderr)
    }

    const result = await finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
        withWriterLock: async (operation) => operation(),
        warn: (_message, fields) => {
          warnings.push(fields)
        },
      },
      item.runDir,
      item.ledger,
    )

    // 실행의 유일한 항목이 무효이므로 병합할 내용이 없다(#10528).
    expect(result).toMatchObject({ outcome: "no_changes" })
    expect(result?.detail).toContain("Dropped 1 invalid memory entry: system/learned.md")
    expect(result?.detail).not.toContain("synthetic-fixture-value")
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.error).toContain("secret-like content")
    expect(JSON.parse(await readFile(join(item.runDir, "final.json"), "utf8"))).toMatchObject({ outcome: "no_changes" })
    expect((await item.store.readState()).active).toBeUndefined()
    // git grep은 못 찾으면 1로 끝난다. 다른 종료 코드는 Git 오류이다.
    const landed = await createNodeGitExec().run(["grep", "-q", "synthetic-fixture-value", "HEAD"], {
      cwd: item.worktree.parent.dir,
      timeoutMs: 30_000,
    })
    expect(landed.code).toBe(1)
    // 같은 대화를 다시 처리하지 않도록 거부된 실행도 커서를 진행한다.
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
    const completionsDir = join(item.identity.paths.reflection, "completions")
    expect(await readReflectionCompletion(completionsDir, item.ledger.runId)).toMatchObject({
      outcome: "no_changes",
      droppedCount: 1,
      dropReason: "frontmatter",
    })
    expect(await item.store.readPark()).toEqual(priorPark)

    // Recreate the window after cleanup but before completion publication.
    await unlink(join(completionsDir, `${item.ledger.runId}.json`))
    await unlink(join(item.runDir, "final.json"))
    const recovered = await finalizeRecordedOutcome(
      { identity: item.identity, reservation: item.store, now: () => Date.parse("2026-08-11T10:01:00.000Z") },
      item.runDir,
      item.ledger,
    )
    expect(recovered?.completion?.droppedCount).toBe(1)
  })

  test("an empty worktree settles as an ordinary no-op and clears prior park state", async () => {
    const item = await fixture(false)
    const reset = await item.worktree.exec.run(["reset", "--hard", item.worktree.baseSha], {
      cwd: item.worktree.dir,
      timeoutMs: 30_000,
    })
    expect(reset.code).toBe(0)
    await writeRunJsonAtomic(join(item.identity.paths.reflection, "park.json"), { version: 1, streak: 1 })

    const result = await finalizeRecordedOutcome(
      { identity: item.identity, reservation: item.store, now: () => Date.parse("2026-08-11T10:01:00.000Z") },
      item.runDir,
      item.ledger,
    )

    expect(result?.completion?.outcome).toBe("no_changes")
    expect(result?.completion?.droppedCount ?? 0).toBe(0)
    expect(await item.store.readPark()).toEqual({ version: 1, streak: 0 })
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
  })

  test("#given a committed oversized description #when the recorded outcome finalizes #then preflight runs before validation and the gate passes", async () => {
    const item = await fixture(false)
    const body = "learned\n"
    await writeFile(
      join(item.worktree.dir, "system/learned.md"),
      renderMemoryFile({ description: `${"summary ".repeat(139)}ending` }, body),
    )
    await new GitMemoryRepo({ dir: item.worktree.dir, agentId: item.identity.id }).commitWrite(
      ["system/learned.md"],
      "reflection expanded summary",
      { agentId: item.identity.id, authorName: "Reflection Agent" },
    )

    const result = await finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
        withWriterLock: async (operation) => operation(),
      },
      item.runDir,
      item.ledger,
    )

    expect(result?.outcome).toBe("merged")
    const parsed = parseMemoryFile(await readFile(join(item.repo.dir, "system/learned.md"), "utf8"))
    expect(parsed.frontmatter.description).toBe(`${"summary ".repeat(127)}summary…`)
    expect(parsed.body).toBe(body)
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
  })

  test("#given integration landed before its checkpoint #when finalization retries #then receipt recovery settles exactly once", async () => {
    const item = await fixture()

    const result = await finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
        withWriterLock: async (operation) => operation(),
      },
      item.runDir,
      item.ledger,
    )

    expect(result?.outcome).toBe("merged")
    expect(await receiptCount(item.repo.dir)).toBe(1)
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
    expect(JSON.parse(await readFile(join(item.runDir, "final.json"), "utf8"))).toMatchObject({
      outcome: "merged",
    })
  }, 30_000)

  test("#given merge cleanup and settlement completed before final publication #when retried #then completion and final repair without duplicate settlement", async () => {
    const item = await fixture()
    expect(await cleanupReflectionWorktree(item.worktree)).toEqual({
      worktreeRemoved: true,
      branchRemoved: true,
    })
    await item.store.complete(item.ledger.runId, "merged")

    const result = await finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
      },
      item.runDir,
      item.ledger,
    )

    expect(result?.outcome).toBe("merged")
    expect(await receiptCount(item.repo.dir)).toBe(1)
    expect((await item.journal.getState()).reflected_completed_steps).toBe(1)
    expect(
      JSON.parse(await readFile(join(item.identity.paths.reflection, "completions", "run-1.json"), "utf8")),
    ).toMatchObject({ outcome: "merged" })
  }, 30_000)

  async function reflectInto(path: string) {
    const item = await fixture(false)
    await mkdir(join(item.worktree.dir, dirname(path)), { recursive: true })
    await writeFile(join(item.worktree.dir, path), `---\ndescription: Learned\n---\n${"L".repeat(400)}`)
    await new GitMemoryRepo({ dir: item.worktree.dir, agentId: item.identity.id }).commitWrite(
      [path],
      "reflection learned something",
      { agentId: item.identity.id, authorName: "Reflection Agent" },
    )
    const ledger: ReservationRunLedger = { ...item.ledger, systemTokenBudget: 100, systemTokenTarget: 80 }
    await writeRunJsonAtomic(join(item.runDir, "ledger.json"), ledger)
    return finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
        withWriterLock: async (operation) => operation(),
      },
      item.runDir,
      ledger,
    )
  }

  test("#given a reflection that grows system/ past its token target #when finalized #then the merge records budget_not_met (#15054)", async () => {
    expect(await reflectInto("system/learned.md")).toMatchObject({ outcome: "merged", reason: "budget_not_met" })
  })

  test("#given a reflection above target that writes only reference/ #when finalized #then no budget reason is recorded (#15054)", async () => {
    const result = await reflectInto("reference/learned.md")
    expect(result?.outcome).toBe("merged")
    expect(result?.reason).toBeUndefined()
  })

  test("#given parent_dirty was checkpointed before cleanup #when finalization retries #then the durable decision and user edit are preserved", async () => {
    const item = await fixture(false)
    await writeFile(join(item.repo.dir, "system", "base.md"), "---\ndescription: Base\n---\nuser edit\n")
    await writeRunJsonAtomic(join(item.runDir, "ledger.json"), {
      ...item.ledger,
      finalizePhase: "validated",
      validatedTipSha: item.validation.tipSha,
      validatedChangedPaths: item.validation.changedPaths,
      finalizeOutcome: "parent_dirty",
      finalizeReason: "parent_dirty",
      finalizeDetail: "parent has user changes",
    })
    await cleanupReflectionWorktree(item.worktree)

    const result = await finalizeRecordedOutcome(
      {
        identity: item.identity,
        reservation: item.store,
        now: () => Date.parse("2026-08-11T10:01:00.000Z"),
      },
      item.runDir,
      item.ledger,
    )

    expect(result?.outcome).toBe("parent_dirty")
    expect(await readFile(join(item.repo.dir, "system", "base.md"), "utf8")).toContain("user edit")
    expect(result?.completion?.detail).toBe("parent has user changes")
  }, 30_000)
})
