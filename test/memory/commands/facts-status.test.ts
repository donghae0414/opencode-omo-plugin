import { describe, expect, it } from "bun:test"
import { dirname } from "node:path"
import { factsParkedCauseSummary } from "../../../src/memory/commands/facts-failure-cause.ts"
import { factsRemediationHint, formatFactsAdvisory, type FactsOverview } from "../../../src/memory/commands/facts-status.ts"
import { BACKOFF, parked, seedFailures } from "./facts-fixture.ts"
import { fixture, NOW, tempRoot, writeRepo } from "./fixture.ts"

const OVERVIEW: FactsOverview = { pending: 0, records: [], now: new Date(NOW) }

describe("/facts status", () => {
  it("counts pending work but shows no failure section on a healthy queue", async () => {
    // 주어진 상태: 대기 중인 작업에 실패 기록이 없다.
    const { command, paths } = await fixture()
    writeRepo(paths.factsQueue, "batch.json", "{}")

    // 실행: 대기열 상태를 요청한다.
    const { message } = await command("facts")

    // 확인: 대기열 수만 보고하고 실패 섹션은 생략한다.
    expect(message).toContain("queued: 1 pending")
    expect(message).toContain("no failing batches")
    expect(message).not.toMatch(/^(parked|backoff):/m)
  })

  it("reports a corrupt ledger without inventing zero failure counts", async () => {
    // 주어진 상태: 실패 원장이 잘못된 JSON이다.
    const { command, paths } = await fixture()
    writeRepo(paths.factsQueue, "failures.json", "{")

    // 실행: 대기열 상태를 요청한다.
    const { message } = await command("facts")

    // 확인: 실패 수 대신 원장 오류를 표시한다.
    expect(message).toContain("failure ledger is UNREADABLE")
    expect(message).toContain("failures.json")
    expect(message).not.toMatch(/^(parked|backoff):/m)
  })

  it("lists exactly the five newest failures and strips child diagnostic frames", async () => {
    // 주어진 상태: 작업 하나와 원장 파일, 실패 여덟 건이 있다.
    const { command, paths } = await fixture()
    const records = Array.from({ length: 7 }, (_, index) => parked({
      conversationId: `conv-${index}`,
      end_message_id: `msg-${index}`,
      lastFailureAt: new Date(NOW - index * 60_000).toISOString(),
      lastDetail: `345 | source frame\nTypeError: failure ${index}\n    at fakeStack`,
    }))
    seedFailures(paths, [BACKOFF, ...records.reverse()])
    writeRepo(paths.factsQueue, "batch.json", "{}")
    writeRepo(paths.factsQueue, "consumed.json", "{}")

    // 실행: 대기열 상태를 요청한다.
    const { message } = await command("facts")

    // 확인: 집계와 제한된 최신 행만 표시하고 원시 진단 줄을 숨긴다.
    expect(message).toContain("queued: 1 pending")
    expect(message).toContain("parked: 7")
    expect(message).toContain("backoff: 1 (next eligible 12m)")
    expect(message.match(/^- conv-\d+/gm)).toEqual(["- conv-0", "- conv-1", "- conv-2", "- conv-3", "- conv-4"])
    expect(message).toContain("TypeError: failure 0")
    expect(message).not.toMatch(/source frame|fakeStack/)
    expect(message).toContain("/facts retry")
  })

  it("resolves a run from its batch id and omits paths for pruned runs", async () => {
    // 주어진 상태: 두 배치는 멈췄지만 하나의 실행 원장만 남아 있다.
    const { command, paths } = await fixture()
    const runId = "facts-deadbeef-2"
    const run = dirname(writeRepo(paths.facts, `runs/${runId}/ledger.json`, JSON.stringify({ runId, batchId: "batch-present" })))
    seedFailures(paths, [
      parked({ conversationId: "kept", lastFailureId: "batch-present" }),
      parked({ conversationId: "pruned", lastFailureId: "batch-pruned" }),
    ])

    // 실행: 실패 목록을 요청한다.
    const { message } = await command("facts")

    // 확인: 살아 있는 실행의 행에만 실제 경로를 넣는다.
    const rows = message.split("\n")
    expect(rows.find((row) => row.startsWith("- kept:"))).toContain(`last run: ${run}`)
    expect(rows.find((row) => row.startsWith("- pruned:"))).toMatch(/^- pruned:.*\(deadline_exceeded\)$/)
  })
})

describe("facts advisories and remediation", () => {
  it.each([
    ["parked and backoff", { records: [parked(), BACKOFF] }, "facts: 1 parked / 1 backoff (next 12m)"],
    ["clean", { pending: 2 }, undefined],
    ["corrupt", { corrupt: "bad JSON" }, "facts: failure ledger unreadable (run /facts for detail)"],
  ] as const)("formats a bounded advisory for a %s ledger", (_label, fields, expected) => {
    // 주어진 상태: 상태별 원장 입력이 있다.
    const state = { ...OVERVIEW, ...fields }
    // 실행: 짧은 안내를 만든다.
    const line = formatFactsAdvisory(state)
    // 확인: 상태와 대기 시간만 한 줄에 넣는다.
    expect(line).toBe(expected)
  })

  it.each([
    ["transient timeout", parked(), /\/facts retry\.$/],
    ["model unavailable", parked({ lastReason: "quick_category_unavailable" }), /memory\.facts\.model.*\/facts retry/],
    ["invalid extraction", parked({ lastReason: "invalid_extraction" }), /parse error.*\/facts retry/],
    ["backoff", BACKOFF, /next attempt in 12m$/],
  ] as const)("distinguishes remediation for %s", (_label, record, expected) => {
    // 주어진 상태: 실패 사유 또는 재시도 시간이 있다.
    const state = { ...OVERVIEW, records: [record] }
    // 실행: 다음 조치를 구한다.
    const hint = factsRemediationHint(state)
    // 확인: 조치나 대기 시간이 사유의 분류와 맞는다.
    expect(hint).toMatch(expected)
  })

  it("offers no remediation on a clean ledger", () => {
    // 주어진 상태: 실패 기록이 없다.
    const state = OVERVIEW
    // 실행: 다음 조치를 구한다.
    const hint = factsRemediationHint(state)
    // 확인: 안내가 없다.
    expect(hint).toBeUndefined()
  })

  it.each([
    ["known causes", [parked(), parked(), parked({ lastReason: "invalid_extraction" })], "causes: timeout x2, parse error x1; "],
    ["unknown cause", [parked({ lastReason: "other" })], ""],
  ] as const)("summarizes %s without guessing and keeps the newest run path", (_label, records, prefix) => {
    // 주어진 상태: 최신 배치의 실행 원장이 남아 있다.
    const factsDir = tempRoot()
    const runId = "facts-abc-3"
    const run = dirname(writeRepo(factsDir, `runs/${runId}/ledger.json`, JSON.stringify({ runId, batchId: "newest" })))
    const mixed = records.map((record, index) => ({
      ...record,
      lastFailureId: index === records.length - 1 ? "newest" : `older-${index}`,
      lastFailureAt: new Date(NOW + index * 1_000).toISOString(),
    }))

    // 실행: 멈춘 배치 사유를 요약한다.
    const summary = factsParkedCauseSummary(mixed, factsDir)

    // 확인: 알려진 사유만 집계하고 실행 경로를 표시한다.
    expect(summary).toBe(`${prefix}last run: ${run}`)
  })

  it("omits the parked summary for backoff-only records", () => {
    // 주어진 상태: 대기 중인 배치만 있다.
    const records = [BACKOFF]
    // 실행: 멈춘 배치를 요약한다.
    const summary = factsParkedCauseSummary(records, undefined)
    // 확인: 요약이 없다.
    expect(summary).toBeUndefined()
  })
})
