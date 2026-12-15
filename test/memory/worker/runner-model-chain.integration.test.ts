// senpi omo-senpi `components/memory/worker/runner-model-chain.integration.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: OpenCode 모델 선택자와 플러그인 설정을 검사한다. OpenCode 2.5.1은 미등록 모델과 인증 누락을 같은 오류로 돌려준다. 주석은 한국어로 쓴다.
import { afterEach, describe, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { GitMemoryRepo } from "../../../src/memory/core/git"
import { harness, assertWorktreesClean, cleanupRunnerHarnesses } from "./runner-integration.test-support"
import { resolveAndPreflightMemoryLaunch } from "../../../src/memory/worker/memory-launch-preflight"
import { readRunJson } from "../../../src/memory/worker/run-artifacts"
import type { ReservationRunLedger } from "../../../src/memory/worker/reservation-run-ledger"
import type { RunnerHarness } from "./runner.test-support"

afterEach(cleanupRunnerHarnesses)

describe("reflection model-chain integration", () => {
  test("#given an extension-only primary and a child-visible fallback #when the primary is missing in the clean child #then reflection retries and records the fallback", async () => {
    // 준비
    let admittedDeadline: number | undefined
    const item: RunnerHarness = await harness({
      childMode: "model-fallback",
      resolveAndPreflightLaunch: async (input) =>
        resolveAndPreflightMemoryLaunch({
          ...input,
          attempt: async (...args) => {
            const child = await input.attempt(...args)
            if (args[1] === 1) {
              admittedDeadline = (
                await readRunJson<ReservationRunLedger>(
                  join(item.identity.paths.reflection, "runs", item.run.runId, "ledger.json"),
                )
              ).hardDeadlineAt
            }
            return child
          },
        }),
    })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result.outcome).toBe("merged")
    expect(item.spawnCalls.map((spawn) => spawn.args[spawn.args.indexOf("-m") + 1])).toEqual([
      "extension-only/primary#off",
      "kimi-coding/fallback#minimal",
    ])
    expect(item.spawnCalls.map((spawn) => spawn.attempt)).toEqual([1, 2])
    if (admittedDeadline === undefined) throw new Error("first attempt did not record its admitted deadline")
    expect(item.spawnCalls[1]?.hardDeadlineAt).toBe(admittedDeadline)
    expect(result.completion).toMatchObject({
      model: "kimi-coding/fallback",
      thinking: "minimal",
      outcome: "merged",
    })
    await assertWorktreesClean(item)
  }, 60_000)

  test("#given the primary model's providers are all cooling down #when the child dies with a 503 #then reflection relaunches on the next candidate and merges", async () => {
    // 준비
    const item = await harness({ childMode: "provider-cooldown" })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result.outcome).toBe("merged")
    expect(item.spawnCalls.map((spawn) => spawn.args[spawn.args.indexOf("-m") + 1])).toEqual([
      "extension-only/primary#off",
      "kimi-coding/fallback#minimal",
    ])
    expect(item.spawnCalls.map((spawn) => spawn.attempt)).toEqual([1, 2])
    expect(result.completion).toMatchObject({
      model: "kimi-coding/fallback",
      thinking: "minimal",
      outcome: "merged",
    })
    await assertWorktreesClean(item)
  }, 60_000)

  test("#given no candidate is visible #when a fresh probe and then its cached negative are used #then both runs proceed reactively", async () => {
    // 준비
    const item = await harness({
      childMode: "commit",
      preflightModels: [{ provider: "other", id: "model" }],
    })

    // 실행
    const fresh = await item.runner.launch(item.run)
    // 첫 번째 실행은 이제 병합하고 cursor를 진행한다. 따라서 두 번째 예약에는 새로운 backlog가 필요하며, stub child의 동일한 commit은 parent에 대한 실제 diff가 필요하여 다시 병합된다.
    await item.journal.reconcile([
      { kind: "assistant", messageId: "assistant-2", textBlocks: ["Remember another fact"] },
    ])
    const parent = new GitMemoryRepo({ dir: item.identity.paths.repo, agentId: item.identity.id })
    await writeFile(
      join(item.identity.paths.repo, "system", "reflected.md"),
      "---\ndescription: Edited between runs\n---\nEdited between runs.\n",
      "utf8",
    )
    await parent.commitWrite(["system/reflected.md"], "edit between runs", {
      agentId: item.identity.id,
      authorName: "Test",
    })
    const cached = await item.runner.launch(await item.reserveAgain())

    // 검사
    expect(fresh.outcome).toBe("merged")
    expect(cached.outcome).toBe("merged")
    expect(item.spawnCalls).toHaveLength(2)
    // 가장 제한이 적은 자식에서 모델을 시도한다. 여기서도 놓치면 모델을 사용할 수 없다(#9175).
    expect(item.spawnCalls.map((spawn) => spawn.env.OPENCODE_CONFIG_CONTENT)).toEqual([undefined, undefined])
    // 플러그인을 끈 목록과 플러그인을 켠 목록을 각각 한 번 읽고 캐시한다.
    expect(await readFile(item.preflightProbeLog, "utf8")).toBe("probe\nprobe\n")
  }, 60_000)

  test("#given every child-visible candidate misses its model or auth #when the chain is exhausted #then the failed outcome fingerprints every attempted cause", async () => {
    // 준비
    const item = await harness({ childMode: "model-exhausted" })

    // 실행
    const result = await item.runner.launch(item.run)

    // 검사
    expect(result).toMatchObject({ outcome: "failed", reason: "spawn_failed" })
    expect(result.detail).toContain("model_not_visible:extension-only/primary,kimi-coding/fallback")
    expect(result.detail).toContain("attempted:extension-only/primary,kimi-coding/fallback")
    expect(item.spawnCalls).toHaveLength(2)
  }, 60_000)
})
