// senpi omo-senpi `components/memory/commands/sleeptime.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode 명령 포트의 알림 또는 오류를 검사한다. dream 항목은 omo 원본 4cda6c98f2, people 항목은 omo 원본 2253abb938의 값이다.
import { describe, expect, test } from "bun:test"
import type { Notice } from "../../../src/goal/notice.ts"
import type { MemoryCommandDeps } from "../../../src/memory/commands/shared.ts"
import { readSettings } from "../../../src/options.ts"
import { createFakeServerContext } from "../../helpers/fake-context.ts"
import { fixture, SESSION } from "./fixture.ts"
import { runSleeptime, resolveSleeptimeSettings } from "../../../src/memory/commands/sleeptime.ts"
const TEST_IDENTITY = "test-memory"

function memorySettings(memory: Readonly<Record<string, unknown>> = {}) {
  return readSettings({ memory }, (problem) => { throw new Error(problem) }).memory
}

async function harness(memory: Readonly<Record<string, unknown>> = {}, unbound = false) {
  const f = await fixture()
  const notices: Notice[] = []
  const deps: MemoryCommandDeps = {
    settings: memorySettings({ ...memory, ...("agents" in memory && typeof memory.agents === "object" && memory.agents !== null && TEST_IDENTITY in memory.agents
      ? { agents: { [f.identity]: memory.agents[TEST_IDENTITY] } } : {}) }),
    sessions: unbound ? { get: async () => undefined } : f.sessions,
    session: createFakeServerContext().context.session,
    notify: async (sessionID, notice) => { expect(sessionID).toBe(SESSION); notices.push(notice) },
    bustPromptCache: () => {},
  }
  return { deps, notices, identity: f.identity }
}
describe("/sleeptime", () => {
  test("#given nudge and facts agent overrides #when resolved and invoked #then they win field by field and carry the override mark", async () => {
    // given
    const { deps, notices, identity } = await harness({
      nudge: { enabled: true, every_user_turns: 20 },
      facts: { enabled: true, debounce_settles: 8 },
      agents: { [TEST_IDENTITY]: { nudge: { every_user_turns: 5 }, facts: { enabled: false } } },
    })

    // when
    const resolved = resolveSleeptimeSettings(deps.settings, identity)
    await runSleeptime(deps, SESSION)
    const text = notices.at(-1)?.message ?? ""

    // then
    expect({ nudge: resolved.nudge, facts: resolved.facts }).toEqual({
      nudge: { enabled: { value: true, overridden: false }, everyUserTurns: { value: 5, overridden: true } },
      facts: { enabled: { value: false, overridden: true }, debounceSettles: { value: 8, overridden: false } },
    })
    expect(text).toContain("Nudge every: every 5 turns [agent override]")
    expect(text).toContain("Facts: off [agent override]")
    expect(text).toContain("Facts debounce: debounce 8 settles\n")
  })

  test("#given default settings #when resolved and invoked #then machine values use their defaults without override flags", async () => {
    // 준비
    const { deps, notices, identity } = await harness()
    const settings = deps.settings

    // 실행
    const resolved = resolveSleeptimeSettings(settings, identity)
    await runSleeptime(deps, SESSION)
    const text = notices.at(-1)?.message
    if (text === undefined) throw new Error("expected /sleeptime to notify")

    // 확인
    expect(resolved).toEqual({
      reflection: {
        enabled: { value: true, overridden: false },
        stepCount: { value: 25, overridden: false },
        onCompaction: { value: true, overridden: false },
        merge: { value: "auto", overridden: false },
        category: { value: "quick", overridden: false },
        timeoutMinutes: { value: 15, overridden: false },
        sandbox: { value: "auto", overridden: false },
      },
      nudge: {
        enabled: { value: true, overridden: false },
        everyUserTurns: { value: 10, overridden: false },
      },
      facts: {
        enabled: { value: true, overridden: false },
        debounceSettles: { value: 4, overridden: false },
      },
      dream: {
        enabled: { value: true, overridden: false },
        idleMinutes: { value: 30, overridden: false },
        minHoursBetween: { value: 24, overridden: false },
        shutdownLaunch: { value: true, overridden: false },
        autoSelectMax: { value: 5, overridden: false },
        autoSelectMaxChars: { value: 150000, overridden: false },
      },
      people: {
        enabled: { value: true, overridden: false },
        maxEntries: { value: 40, overridden: false },
        maxEntryChars: { value: 200, overridden: false },
      },
      soul: { editNotice: { value: true, overridden: false } },
    })
    expect(text).toContain("Reflection: on")
    expect(text).toContain("People: on\nPeople entries: max 40 entries\nPeople chars: max 200 chars\n")
    expect(text).toContain("Dream select chars: max 150000 chars")
    expect(text).toContain("Dream now: /dream [--auto|--recent N|--conversation <ids>] [focus]")
    expect(notices).toEqual([{ title: "/sleeptime", message: text, variant: "info" }])
  })

  test("#given per-agent overrides #when resolved and invoked #then override values and flags win field by field", async () => {
    // 준비
    const { deps, notices, identity } = await harness({
      nudge: { enabled: false, every_user_turns: 20 },
      facts: { enabled: false, debounce_settles: 8 },
      agents: {
        [TEST_IDENTITY]: {
          reflection: {
            enabled: false,
            trigger: { step_count: 5, on_compaction: false },
            merge: "integration",
            category: "deep",
            timeout_minutes: 30,
            sandbox: "required",
          },
          dream: { shutdown_launch: false, auto_select_max: 3, auto_select_max_chars: 25000 },
          people: { enabled: false, max_entries: 20, max_entry_chars: 100 },
          soul: { edit_notice: false },
        },
      },
    })
    const settings = deps.settings

    // 실행
    const resolved = resolveSleeptimeSettings(settings, identity)
    await runSleeptime(deps, SESSION)
    const text = notices.at(-1)?.message
    if (text === undefined) throw new Error("expected /sleeptime to notify")

    // 확인
    expect(resolved).toEqual({
      reflection: {
        enabled: { value: false, overridden: true },
        stepCount: { value: 5, overridden: true },
        onCompaction: { value: false, overridden: true },
        merge: { value: "integration", overridden: true },
        category: { value: "deep", overridden: true },
        timeoutMinutes: { value: 30, overridden: true },
        sandbox: { value: "required", overridden: true },
      },
      nudge: {
        enabled: { value: false, overridden: false },
        everyUserTurns: { value: 20, overridden: false },
      },
      facts: {
        enabled: { value: false, overridden: false },
        debounceSettles: { value: 8, overridden: false },
      },
      dream: {
        enabled: { value: true, overridden: false },
        idleMinutes: { value: 30, overridden: false },
        minHoursBetween: { value: 24, overridden: false },
        shutdownLaunch: { value: false, overridden: true },
        autoSelectMax: { value: 3, overridden: true },
        autoSelectMaxChars: { value: 25000, overridden: true },
      },
      people: {
        enabled: { value: false, overridden: true },
        maxEntries: { value: 20, overridden: true },
        maxEntryChars: { value: 100, overridden: true },
      },
      soul: { editNotice: { value: false, overridden: true } },
    })
    for (const line of [
      "Dream shutdown: shutdown launch off [agent override]",
      "Dream select: select max 3 [agent override]",
      "Dream select chars: max 25000 chars [agent override]",
      "Reflection: off [agent override]",
      "On compaction: off [agent override]",
      "Category: deep [agent override]",
      "Sandbox: required [agent override]",
      "People: off [agent override]",
      "People entries: max 20 entries [agent override]",
      "People chars: max 100 chars [agent override]",
    ]) {
      expect(text).toContain(line)
    }
    expect(notices).toEqual([{ title: "/sleeptime", message: text, variant: "info" }])
  })

  test("throws an actionable error for an unbound session", async () => {
    const { deps, notices } = await harness({}, true)
    await expect(runSleeptime(deps, SESSION)).rejects.toThrow("not bound")
    expect(notices).toEqual([])
  })
})
