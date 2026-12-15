// senpi omo-senpi `components/memory/worker/health-alert.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// oh-my-openagent 4cda6c98f2까지의 수정(469fed88d5)을 반영했다.
// 바꾼 점: TUI 대신 NoticeSpec의 제목, 톤, 요약, 상세 필드를 검사한다.
// allow: SIZE_OK — 업스트림 테스트의 공유 픽스처와 시나리오를 함께 유지한다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { homeRelativePath } from "../../../src/memory/worker/child-log"
import { readReflectionHealth, REFLECTION_HEALTH_STALE_MS } from "../../../src/memory/worker/health"
import {
  emitReflectionHealthAlert,
  REFLECTION_HEALTH_ENTRY_TYPE,
  renderReflectionHealthEntry,
  type ReflectionHealthEntry,
} from "../../../src/memory/worker/health-alert"
import { CapturedCompletionApi } from "./runner.test-support"

const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

describe("reflection health alert", () => {
  test("warns once at three consecutive all-dropped runs without changing the failure streak", async () => {
    const root = await mkdtemp(join(tmpdir(), "reflection-health-dropped-"))
    roots.push(root)
    const harness = liveHarness()
    const now = Date.parse("2026-09-09T12:00:00.000Z")
    const addRun = (index: number, overrides: Record<string, unknown> = {}) =>
      writeFile(
        join(root, `run-${index}.json`),
        JSON.stringify({
          ...completion(`run-${index}`, new Date(now - 1000 + index).toISOString(), "child exit"),
          ...overrides,
        }),
      )
    await addRun(0)
    for (const index of [1, 2]) await addRun(index, { outcome: "no_changes", droppedCount: 2 })

    const alert = (runId: string) =>
      emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once, { observedRunIds: [runId], now })
    expect(await alert("run-2")).toBe(false)
    expect(await readReflectionHealth(root, { now })).toMatchObject({ allDroppedStreak: 2, streak: 1 })
    await addRun(3, { outcome: "no_changes", droppedCount: 1 })
    expect(await alert("foreign-run")).toBe(false)
    expect(await alert("run-3")).toBe(true)
    expect(await alert("run-3")).toBe(false)
    expect(harness.notifications).toEqual(["Memory reflection dropped every entry in 3 runs in a row."])
    expect(await readReflectionHealth(root, { now: now + REFLECTION_HEALTH_STALE_MS })).toMatchObject({
      allDroppedStreak: 0,
      streak: 0,
    })

    // Missing count is the legacy wire shape for a genuine no-op.
    await addRun(4, { outcome: "no_changes" })
    expect(await alert("run-4")).toBe(false)
    expect(await readReflectionHealth(root, { now })).toMatchObject({ allDroppedStreak: 0, streak: 0 })
    expect(harness.notifications).toHaveLength(1)
  })

  test("#given three stable failures and a live UI #when health alerting repeats in one session #then one entry and one warning are emitted", async () => {
    const root = await failureStreak(3, "stable")
    const harness = liveHarness()

    await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)
    await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect(harness.api.entries.filter((entry) => entry.customType === REFLECTION_HEALTH_ENTRY_TYPE)).toHaveLength(1)
    expect(harness.notifications).toHaveLength(1)
  })

  test("#given the alert entry is appended #when the transcript is inspected #then it carries the streak fingerprint and remediation", async () => {
    const root = await failureStreak(3, "stable")
    const harness = liveHarness()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect(emitted).toBe(true)
    const entry = harness.api.entries.find((item) => item.customType === REFLECTION_HEALTH_ENTRY_TYPE)?.data as Record<
      string,
      unknown
    >
    expect(entry).toMatchObject({
      schemaVersion: 1,
      identity: "agent-test",
      streak: 3,
      fingerprint: "child_exit:stable",
      lastReason: "child_exit",
      lastDetail: "stable",
    })
    expect(typeof entry.recommendation).toBe("string")
  })

  test("#given completions beside the newest failing run's log #when the alert fires #then the remediation names that log's absolute path", async () => {
    // 완료 기록과 실행 기록은 같은 reflection 디렉터리 아래에 있다.
    const reflection = await mkdtemp(join(tmpdir(), "reflection-health-alert-dir-"))
    roots.push(reflection)
    const completions = join(reflection, "completions")
    await mkdir(completions)
    for (let index = 0; index < 3; index += 1) {
      await writeFile(
        join(completions, `run-${index}.json`),
        JSON.stringify(completion(`run-${index}`, minutesAgo(60 - index * 10), "stable")),
      )
    }
    const log = join(reflection, "runs", "run-2", "child-stderr.log")
    await mkdir(join(reflection, "runs", "run-2"), { recursive: true })
    await writeFile(log, "stable\n")
    const harness = liveHarness()

    await emitReflectionHealthAlert(completions, "agent-test", harness.live, harness.once)

    const expected = homeRelativePath(log)
    const entry = harness.api.entries.find((item) => item.customType === REFLECTION_HEALTH_ENTRY_TYPE)
      ?.data as ReflectionHealthEntry
    expect(entry.recommendation).toBe(`inspect ${expected}`)
    expect(entry.recommendation).toContain("inspect ")
    expect(entry.recommendation).toContain(join("runs", "run-2", "child-stderr.log"))
    expect(entry.recommendation).not.toContain("<runId>")
    expect(harness.notifications[0]).toContain(expected)
  })

  test("#given a child that died inside a Bun code frame #when the alert fires #then neither the notice nor the entry carries source lines", async () => {
    // Bun의 오류 출력은 코드 프레임과 속성 행을 포함한다.
    const root = await failureStreak(3, BUN_CRASH_STDERR)
    const harness = liveHarness()

    await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    // 알림에는 원인만 넣고 소스 코드 행은 넣지 않는다.
    const notice = harness.notifications[0] ?? ""
    expect(notice).not.toMatch(/\d+\s\|\s/)
    expect(notice).not.toContain("const ")
    expect(notice).not.toContain("at getBuiltinThemes")
    expect(notice).toContain("ENOENT: no such file or directory")
    const entry = harness.api.entries.find((item) => item.customType === REFLECTION_HEALTH_ENTRY_TYPE)
      ?.data as ReflectionHealthEntry
    expect(entry.lastDetail).toBe(
      "ENOENT: no such file or directory, open '/opt/omo-runtime/dist/modes/interactive/theme/dark.json'",
    )
    expect(entry.fingerprint).not.toMatch(/\d+\s\|\s/)
  })

  test("#given a streak of model misses no child can see even with extensions #when alerting runs #then the park alert stays its only notice", async () => {
    const root = await failureStreak(
      3,
      "model_unreachable_with_extensions; model_not_visible:gw/model; attempted:gw/model",
    )
    const harness = liveHarness()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect({ emitted, notifications: harness.notifications }).toEqual({ emitted: false, notifications: [] })
  })

  test("#given only two consecutive failures #when alerting runs #then the streak threshold suppresses the alert", async () => {
    const root = await failureStreak(2, "stable")
    const harness = liveHarness()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect(emitted).toBe(false)
    expect(harness.api.entries).toHaveLength(0)
    expect(harness.notifications).toEqual([])
  })

  test("#given a long streak whose recent failures each differ #when alerting runs #then the unstable fingerprint suppresses the alert", async () => {
    const root = await mkdtemp(join(tmpdir(), "reflection-health-alert-"))
    roots.push(root)
    for (let index = 0; index < 3; index += 1) {
      await writeFile(
        join(root, `run-${index}.json`),
        JSON.stringify(completion(`run-${index}`, minutesAgo(60 - index * 10), `detail-${index}`)),
      )
    }
    const harness = liveHarness()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect(emitted).toBe(false)
    expect(harness.api.entries).toHaveLength(0)
  })

  test("#given a stable streak a week stale #when alerting runs #then recency suppresses the alert", async () => {
    const root = await mkdtemp(join(tmpdir(), "reflection-health-alert-"))
    roots.push(root)
    for (let index = 0; index < 3; index += 1) {
      await writeFile(
        join(root, `run-${index}.json`),
        JSON.stringify(completion(`run-${index}`, daysAgo(10 - index), "stable")),
      )
    }
    const harness = liveHarness()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", harness.live, harness.once)

    expect(emitted).toBe(false)
    expect(harness.api.entries).toHaveLength(0)
    expect(harness.notifications).toEqual([])
  })

  test("#given a session without a UI #when alerting runs #then nothing is appended", async () => {
    const root = await failureStreak(3, "stable")
    const api = new CapturedCompletionApi()

    const emitted = await emitReflectionHealthAlert(root, "agent-test", { sessionId: "session-a", api }, () => true)

    expect(emitted).toBe(false)
    expect(api.entries).toHaveLength(0)
  })

  test("#given the same fingerprint in a second session #when alerting runs #then the guard key admits the new session", async () => {
    const root = await failureStreak(3, "stable")
    const seen = new Set<string>()
    const once = (key: string): boolean => {
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }
    const first = liveHarness("session-a")
    const second = liveHarness("session-b")

    await emitReflectionHealthAlert(root, "agent-test", first.live, once)
    await emitReflectionHealthAlert(root, "agent-test", second.live, once)

    expect([...seen]).toEqual(["session-a:child_exit:stable", "session-b:child_exit:stable"])
    expect(second.api.entries.filter((entry) => entry.customType === REFLECTION_HEALTH_ENTRY_TYPE)).toHaveLength(1)
  })
})

/** Bun 오류 출력의 코드 프레임, 포인터, 속성 행, 스택, 버전 정보이다. */
const BUN_CRASH_STDERR = [
  '340 |         const darkPath = path.join(themesDir, "dark.json");',
  '341 |         const lightPath = path.join(themesDir, "light.json");',
  "344 |         BUILTIN_THEMES = {",
  '345 |             dark: JSON.parse(fs.readFileSync(darkPath, "utf-8")),',
  "                                      ^",
  "ENOENT: no such file or directory, open '/opt/omo-runtime/dist/modes/interactive/theme/dark.json'",
  '    path: "/opt/omo-runtime/dist/modes/interactive/theme/dark.json",',
  '  syscall: "open",',
  "    errno: -2,",
  '     code: "ENOENT"',
  "",
  "      at getBuiltinThemes (/global/node_modules/@code-yeongyu/senpi/dist/modes/interactive/theme/theme.js:345:33)",
  "      at loadTheme (/global/node_modules/@code-yeongyu/senpi/dist/modes/interactive/theme/theme.js:513:23)",
  "",
  "Bun v1.4.2 (macOS arm64)",
].join("\n")

const HEALTH: ReflectionHealthEntry = {
  schemaVersion: 1,
  identity: "project-a1b2c3d4",
  streak: 4,
  fingerprint: "child_exit:merge refused",
  lastReason: "child_exit",
  lastDetail: "merge refused",
  sinceISO: "2026-08-12T22:15:00.000Z",
  recommendation: "run /login <provider>",
}

describe("renderReflectionHealthEntry house notice contract", () => {
  test("#given a fragment recommendation #when building the notice #then the why line is a full sentence and the extra rows are empty", () => {
    const component = renderReflectionHealthEntry({ data: HEALTH })

    expect(component).toMatchObject({
      title: "✗ Memory reflection failing · 4 runs in a row",
      tone: "error",
      why: "Run /login <provider>.",
      extra: [],
    })
  })

  test("#when building the notice #then the detail row carries reason since and identity", () => {
    const component = renderReflectionHealthEntry({ data: HEALTH })

    expect(component?.expandedLine).toBe(
      "reason child_exit · merge refused · since 2026-08-12T22:15:00.000Z · identity project-a1b2c3d4",
    )
  })

  test("#given failure launcher attribution #when building the notice #then the detail row identifies both runtimes", () => {
    const component = renderReflectionHealthEntry(
      {
        data: {
          ...HEALTH,
          launcher: {
            runtime: "old-runtime",
            execPath: "/old/omo",
            pid: 11,
          },
          thisRuntime: "new-runtime",
          streakRuntimes: ["old-runtime", "older-runtime"],
        },
      },
    )

    expect(component?.expandedLine).toContain(
      "launched by old-runtime · this session new-runtime · across 2 runtimes",
    )
  })
})

function liveHarness(sessionId = "session-a") {
  const api = new CapturedCompletionApi()
  const notifications: string[] = []
  const seen = new Set<string>()
  return {
    api,
    notifications,
    live: {
      sessionId,
      api,
      ui: { notify: (message: string) => notifications.push(message) },
    },
    once: (key: string): boolean => {
      if (seen.has(key)) return false
      seen.add(key)
      return true
    },
  }
}

async function failureStreak(count: number, detail: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "reflection-health-alert-"))
  roots.push(root)
  for (let index = 0; index < count; index += 1) {
    await writeFile(
      join(root, `run-${index}.json`),
      JSON.stringify(completion(`run-${index}`, minutesAgo(60 - index * 10), detail)),
    )
  }
  return root
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString()
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60_000).toISOString()
}

function completion(runId: string, finishedAt: string, detail: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    runId,
    identity: "agent-test",
    category: "quick",
    conversationIds: ["past-session"],
    trigger: "manual",
    outcome: "failed",
    reason: "child_exit",
    detail,
    startedAt: finishedAt,
    finishedAt,
    delivery: { status: "consumed" },
  }
}
