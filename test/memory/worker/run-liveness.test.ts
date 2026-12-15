// senpi omo-senpi `components/memory/worker/run-liveness.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"

import { classifyRunProcess, isLauncherDead, waitUntil } from "../../../src/memory/worker/run-liveness"

const alive = () => "alive" as const
const dead = () => "dead" as const

describe("run process liveness across start-identity schemes", () => {
  test("#given a run deadline minutes away #when its observer cancels #then the timer wait rejects immediately", async () => {
    const controller = new AbortController()
    const reason = new Error("observer deadline")
    const pending = waitUntil(Date.now() + 60_000, Date.now, controller.signal).then(
      () => undefined,
      (error: unknown) => error,
    )
    controller.abort(reason)
    expect(await pending).toBe(reason)
  })

  test("#given a live pid recorded with ps-lstart and read back as proc-start-epoch #when classified #then the mismatch is not pid reuse and the process is alive", async () => {
    const recorded = "ps-lstart:Tue Sep 15 14:59:03 2026"
    const actual = "proc-start-epoch:1789452000"

    const verdict = await classifyRunProcess(222, recorded, {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => actual,
    })

    expect(verdict).toBe("alive")
  })

  test("#given a live pid whose recorded and actual identities share a scheme but differ #when classified #then the pid was reused and the process is dead", async () => {
    const recorded = "proc-start-epoch:1789452000"
    const actual = "proc-start-epoch:1789455600"

    const verdict = await classifyRunProcess(222, recorded, {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => actual,
    })

    expect(verdict).toBe("dead")
  })

  test("#given a live pid with a matching identity #when classified #then it is alive", async () => {
    const verdict = await classifyRunProcess(222, "proc-start-epoch:1789452000", {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => "proc-start-epoch:1789452000",
    })

    expect(verdict).toBe("alive")
  })

  test("#given a pid the kernel no longer knows #when classified #then it is dead regardless of the recorded scheme", async () => {
    const verdict = await classifyRunProcess(222, "ps-lstart:Tue Sep 15 14:59:03 2026", {
      getPidLiveness: dead,
      getProcessStartIdentity: async () => null,
    })

    expect(verdict).toBe("dead")
  })

  test("#given a dead pid recorded with no start #when classified by reconciliation #then it stays unknown, so queued and deadline waits are unchanged (C20 control)", async () => {
    const verdict = await classifyRunProcess(424242, undefined, {
      getPidLiveness: dead,
      getProcessStartIdentity: async () => null,
    })

    expect(verdict).toBe("unknown")
  })

  test("#given scheme-less legacy identities that differ #when classified #then raw inequality still means pid reuse", async () => {
    const verdict = await classifyRunProcess(222, "supervisor-start", {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => "different-start",
    })

    expect(verdict).toBe("dead")
  })

  test("#given a live launcher recorded with ps-lstart and read back as proc-start-epoch #when probed #then the launcher is not dead", async () => {
    const verdict = await isLauncherDead(111, "ps-lstart:Tue Sep 15 14:59:03 2026", {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => "proc-start-epoch:1789452000",
    })

    expect(verdict).toBe(false)
  })

  test("#given a live launcher pid reused by another process in the same scheme #when probed #then the launcher is dead", async () => {
    const verdict = await isLauncherDead(111, "proc-start-epoch:1789452000", {
      getPidLiveness: alive,
      getProcessStartIdentity: async () => "proc-start-epoch:1789455600",
    })

    expect(verdict).toBe(true)
  })

  // 로컬 ps-lstart 시각과 UTC 시각의 차이가 시간대 범위를 넘을 때만 PID 재사용으로 본다(#15362, #15383).
  test.each([
    ["no zone offset maps onto", "ps-lstart:Tue Sep 15 14:59:03 2026", "ps-lstart-utc:Thu Sep 17 14:59:03 2026", true],
    [
      "a real zone offset maps onto",
      "ps-lstart:Tue Sep 15 23:59:03 2026",
      "ps-lstart-utc:Tue Sep 15 14:59:03 2026",
      false,
    ],
    [
      "names, in another scheme (#8304), the same instant as",
      "ps-lstart:Tue Sep 15 15:00:00 2026",
      "proc-start-epoch:1789452000",
      false,
    ],
  ] as const)(
    "#given a live pid whose legacy ps-lstart start %s the live start #when classified and probed #then reuse is proven only outside the zone bound",
    async (_name, recorded, actual, reused) => {
      const seams = { getPidLiveness: alive, getProcessStartIdentity: async () => actual }

      const verdicts = [await classifyRunProcess(222, recorded, seams), await isLauncherDead(111, recorded, seams)]

      expect(verdicts).toEqual([reused ? "dead" : "alive", reused])
    },
  )
})
