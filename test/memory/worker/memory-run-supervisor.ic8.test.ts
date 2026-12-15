// senpi omo-senpi `components/memory/worker/memory-run-supervisor.ic8.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 주석은 한국어로 쓴다.
// allow: SIZE_OK — 상위 테스트의 독립된 시나리오와 동기화 도우미를 같은 파일에 둔다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync } from "node:fs"
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createLockRecord } from "../../../src/memory/core/locks/lock-record"
import { LockContentionError } from "../../../src/memory/core/locks/acquire-core"
import { withLock } from "../../../src/memory/core/locks/acquire"
import { createMemoryRunSupervisorIc8Harness, IC8_PLATFORMS, IC8_WAIT_MS } from "./memory-run-supervisor-ic8-harness"
import { terminateProcessGroup } from "./memory-run-supervisor-ic8-process-groups"
import { withRunTerminalGate } from "../../../src/memory/worker/run-terminal-gate"
import { waitForFilesystemState } from "./supervisor-test-signals"

setDefaultTimeout(IC8_WAIT_MS)
const harness = createMemoryRunSupervisorIc8Harness()
const {
  advanceClock,
  cleanup,
  cleanupExitResources,
  cleanupRunResources,
  launchSupervisor,
  makeRun,
  processGroupIsAlive,
  resourceCounts,
  trackProcessGroup,
  untrackProcessGroup,
  waitBounded,
  waitForExit,
  waitForPath,
} = harness

afterEach(async () => harness.cleanup())

describe("memory run supervisor IC-8 containment", () => {
  test("#given a guard stalled before ready #then the startup deadline contains it and frees the slot", async () => {
    if (process.platform === "win32") return
    const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("stubborn")
    await writeFile(join(runDir, "stall-before-ready"), "")
    const signalLog = join(runDir, "external-signals.jsonl")
    await writeFile(signalLog, "")
    const supervisor = launchSupervisor(
      runDir,
      clockPath,
      "posix",
      join(import.meta.dir, "__fixtures__/supervisor-signal-spy.ts"),
    )
    const exit = waitForExit(supervisor)
    const guardSocket = await exitSocketAccepted
    await waitForPath(join(runDir, "guard.pid"))
    const guardPid = Number(await readFile(join(runDir, "guard.pid"), "utf8"))
    try {
      await advanceClock(clockPath, 3_000)
      const outcomePath = join(runDir, "outcome.json")
      await waitForPath(outcomePath, 3_000).catch((cause: unknown) => {
        throw new Error(
          `startup outcome missing; guard socket open=${!guardSocket.destroyed}, slot held=${existsSync(slotPath(runDir))}`,
          { cause },
        )
      })
      await waitBounded(childExited, 3_000, "stalled guard to exit at the startup deadline")
      expect(await exit).toEqual({ code: 0, signal: null })
      expect(JSON.parse(await readFile(outcomePath, "utf8"))).toMatchObject({
        timedOut: true,
        childExit: { code: null, signal: "SIGKILL" },
      })
      expect(existsSync(join(runDir, "child-started.json"))).toBe(false)
      expect(existsSync(slotPath(runDir))).toBe(false)
      expect(await readFile(signalLog, "utf8")).toBe("")
    } finally {
      if (!guardSocket.destroyed) killFixturePid(guardPid)
      await exit
    }
  })

  test("#given bootstrap close with a live guard and model #then publication and admission wait for containment", async () => {
    if (process.platform === "win32") return
    const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("stubborn")
    const supervisor = launchSupervisor(
      runDir,
      clockPath,
      "posix",
      join(import.meta.dir, "__fixtures__/supervisor-signal-spy.ts"),
    )
    const exit = waitForExit(supervisor)
    const modelSocket = await exitSocketAccepted
    const guard = Number(await readFile(join(runDir, "guard.pid"), "utf8"))
    const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
    process.kill(guard, "SIGSTOP")
    try {
      killFixturePid(childPid)
      await waitForPath(join(runDir, "bootstrap-closed"))
      // 디스크의 파일만으로는 슬롯이 살아 있다고 증명할 수 없다. 다른 실행은 supervisor가 명시적으로 놓기 전에 종료한 bootstrap의 슬롯을 회수할 수 있다.
      const admitted = await slotAdmitsContender(runDir)
      if (admitted) await waitForPath(join(runDir, "outcome.json"))
      expect({
        admitted,
        published: existsSync(join(runDir, "outcome.json")),
        modelAlive: !modelSocket.destroyed,
      }).toEqual({ admitted: false, published: false, modelAlive: true })
    } finally {
      process.kill(guard, "SIGCONT")
      await waitBounded(childExited, 3_000, "guard to contain the model after bootstrap close")
      await exit
    }
    expect(await exit).toEqual({ code: 0, signal: null })
    expect(JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))).toMatchObject({
      timedOut: false,
      childExit: { code: null, signal: "SIGKILL" },
    })
    expect(existsSync(slotPath(runDir))).toBe(false)
  })

  test("#given a reader dead before EOF #then stale reclaim waits for the last group member", async () => {
    if (process.platform === "win32") return
    const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("stubborn")
    const supervisor = launchSupervisor(
      runDir,
      clockPath,
      "posix",
      join(import.meta.dir, "__fixtures__/supervisor-signal-spy.ts"),
    )
    const exit = waitForExit(supervisor)
    const modelSocket = await exitSocketAccepted
    const guard = Number(await readFile(join(runDir, "guard.pid"), "utf8"))
    const reader = Number(await readFile(join(runDir, "reader.pid"), "utf8"))
    const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
    process.kill(guard, "SIGSTOP")
    try {
      killFixturePid(childPid)
      await waitForPath(join(runDir, "bootstrap-closed"))
      killFixturePid(reader)
      // reader, supervisor, 그룹 리더는 모두 종료했고 소켓 상대는 남아 있다.
      expect(await exit).toEqual({ code: 1, signal: null })
      expect({
        admitted: await slotAdmitsContender(runDir),
        modelAlive: !modelSocket.destroyed,
        published: existsSync(join(runDir, "outcome.json")),
      }).toEqual({ admitted: false, modelAlive: true, published: false })
    } finally {
      process.kill(guard, "SIGCONT")
      await waitBounded(childExited, 3_000, "guard to contain the surviving owned model")
      await exit
    }
    expect(await slotAdmitsContender(runDir, 3_000)).toBe(true)
  })

  test("#given an owned child before deadline #when the supervisor receives TERM #then its exit handler contains the group", async () => {
    if (process.platform === "win32") return
    const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("stubborn")
    const supervisor = launchSupervisor(runDir, clockPath, "posix")
    const exit = waitForExit(supervisor)
    await exitSocketAccepted
    supervisor.kill("SIGTERM")
    expect(await exit).toEqual({ code: 143, signal: null })
    await waitBounded(childExited, 3_000, "owned socket close on supervisor exit")
  })

  test("#given a timely nonzero model exit without pipe status #then the durable code wins over the bootstrap's zero", async () => {
    if (process.platform === "win32") return
    const { runDir, clockPath } = await makeRun("inspect")
    const supervisor = launchSupervisor(
      runDir,
      clockPath,
      "posix",
      join(import.meta.dir, "__fixtures__/supervisor-signal-spy.ts"),
    )
    expect(await waitForExit(supervisor)).toEqual({ code: 0, signal: null })
    expect(JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))).toMatchObject({
      timedOut: false,
      childExit: { code: 23, signal: null },
    })
    expect(existsSync(slotPath(runDir))).toBe(false)
  })

  for (const duringGrace of [false, true]) {
    test(`#given bootstrap loss ${duringGrace ? "during grace" : "before deadline"} without pipe status #then containment does not wait for or signal at a later deadline`, async () => {
      if (process.platform === "win32") return
      const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun(
        duringGrace ? "with-stubborn-grandchild" : "stubborn",
      )
      const supervisor = launchSupervisor(
        runDir,
        clockPath,
        "posix",
        join(import.meta.dir, "__fixtures__/supervisor-signal-spy.ts"),
      )
      const exit = waitForExit(supervisor)
      await exitSocketAccepted
      await waitForPath(join(runDir, "child-started.json"))
      const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
      const peer = JSON.parse(
        await readFile(join(runDir, duringGrace ? "grandchild.json" : "child-started.json"), "utf8"),
      )
      if (duringGrace) {
        await advanceClock(clockPath, 2_000)
        const record = join(runDir, "child-exit.json")
        await waitForPath(record)
        expect(JSON.parse(await readFile(record, "utf8"))).toMatchObject({ code: 0, signal: null, timedOut: true })
      }
      const spyLog = join(runDir, "external-signals.jsonl")
      await writeFile(spyLog, "")
      try {
        const containedBeforeDeadline = await withRunTerminalGate(runDir, "run-ic8", async () => {
          killFixturePid(childPid)
          const contained = await waitBounded(
            childExited,
            3_000,
            "owned child to close after bootstrap loss with clock frozen",
          ).then(
            () => true,
            () => false,
          )
          // 게시하는 동안 BOTH 대기 중인 순간들을 통과할 때 슈퍼바이저를 살린다.
          if (contained) await waitForPath(join(runDir, "publishing.json"))
          await advanceClock(clockPath, 3_000)
          return contained
        })
        expect(await exit).toEqual({ code: 0, signal: null })
        expect(await readFile(spyLog, "utf8")).toBe("")
        expect(containedBeforeDeadline).toBe(true)
        const outcome = JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))
        expect(outcome).toMatchObject({
          timedOut: duringGrace,
          childExit: duringGrace ? { code: 0, signal: null } : { code: null, signal: "SIGKILL" },
        })
      } finally {
        // RED에서 스파이가 오래된 그룹 신호를 삼키므로 소켓 피어만 정리한다.
        if (!(await exitSocketAccepted).destroyed) {
          killFixturePid(peer.pid)
          await childExited
        }
      }
    })
  }

  test("#given a connected model child #when the supervisor is killed and test cleanup runs #then cleanup terminates the child group and releases the socket", async () => {
    // 준비
    const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("graceful")
    const supervisor = launchSupervisor(runDir, clockPath, "posix")
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))
    await exitSocketAccepted
    const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as { readonly childPid: number }
    expect(processGroupIsAlive(ledger.childPid)).toBe(true)

    // 실행
    supervisor.kill("SIGKILL")
    await exit
    await cleanupRunResources()
    await childExited

    // 검사
    expect(processGroupIsAlive(ledger.childPid)).toBe(false)
    expect(resourceCounts()).toEqual({
      exitServers: 0,
      acceptedSockets: 0,
      childExitTimeouts: 0,
    })
  }, 10_000)

  test("#given an unconnected exit server #when test cleanup runs #then the listener and timeout are released", async () => {
    // 준비
    const { childExited, exitSocketAccepted } = await makeRun("graceful")
    expect(resourceCounts()).toEqual({
      exitServers: 1,
      acceptedSockets: 0,
      childExitTimeouts: 1,
    })

    // 실행
    await cleanupExitResources()

    // 검사
    expect(resourceCounts()).toEqual({
      exitServers: 0,
      acceptedSockets: 0,
      childExitTimeouts: 0,
    })
    expect(await settlementState(exitSocketAccepted)).toBe("rejected")
    expect(await settlementState(childExited)).toBe("rejected")
  })

  test("#given a missing run ledger #when cleanup reports the ledger error #then sockets and the run root are still removed", async () => {
    // 준비
    const { runDir } = await makeRun("graceful")
    await rm(join(runDir, "ledger.json"))

    // 실행
    const result = cleanup()

    // 검사
    await expect(result).rejects.toThrow("ledger.json")
    expect(resourceCounts()).toEqual({
      exitServers: 0,
      acceptedSockets: 0,
      childExitTimeouts: 0,
    })
    expect(existsSync(runDir)).toBe(false)
  })

  test("#given taskkill returns nonzero #when a Windows process group is terminated #then cleanup fails closed", async () => {
    await expect(
      terminateProcessGroup(123, {
        platform: "win32",
        runTaskkill: async () => ({ status: 1 }),
        killGroup: () => {},
        probeGroup: () => {},
      }),
    ).rejects.toThrow("taskkill failed with exit code 1")
  })

  test("#given injected Windows and a child that exits during grace #when the hard deadline arrives #then the deadline tree-kill runs and the supervisor's forced kill stays unused", async () => {
    // 준비
    const { runDir, clockPath, childExited } = await makeRun("graceful")
    const supervisor = launchSupervisor(runDir, clockPath, "win32")
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))

    // 실행
    await advanceClock(clockPath, 2_000)
    await childExited
    const result = await exit
    const outcome = JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8")) as {
      readonly timedOut: boolean
      readonly childExit: { readonly code: number | null; readonly signal: string | null }
    }
    const invocationPath = join(runDir, "taskkill-invocation.json")
    await waitForPath(invocationPath)
    const invocationBeforeGrace = JSON.parse(await readFile(invocationPath, "utf8")) as { readonly args: string[] }
    const invocationMtimeBeforeGrace = (await stat(invocationPath)).mtimeMs
    await advanceClock(clockPath, 3_000)

    // then: 마감 시점의 tree-kill이 모델을 종료했고, 두 번째 강제 유예 kill은 따르지 않는다.
    expect(result).toEqual({ code: 0, signal: null })
    expect(outcome.timedOut).toBe(true)
    // 실제 Windows는 종료된 모델을 exit code 1로 종료하고, 그 외에는 taskkill 픽스처가 이를 SIGKILL한다.
    if (process.platform === "win32") expect(outcome.childExit).toEqual({ code: 1, signal: null })
    else expect(outcome.childExit).toEqual({ code: null, signal: "SIGKILL" })
    expect(invocationBeforeGrace.args.slice(-4)).toEqual(["/pid", expect.any(String), "/T", "/F"])
    expect((await stat(invocationPath)).mtimeMs).toBe(invocationMtimeBeforeGrace)
  }, 60_000)

  test("#given no supervisor #when the deadline crosses while the model's exit is published #then the bootstrap ends its group and frees the slot", async () => {
    if (process.platform === "win32") return
    // given: 마감 전에 스스로 종료하는 모델과, 해당 종료를 보고한 직후에 마감에 도달하는 부트스트랩.
    const { runDir, clockPath } = await makeRun("release-exit")
    const supervisor = launchSupervisor(runDir, clockPath, "posix", undefined, {
      BUN_OPTIONS: `--preload ${join(import.meta.dir, "__fixtures__", "supervisor-cross-deadline-on-status.cjs")}`,
      OMO_MEMORY_SUPERVISOR_TEST_CROSS_DEADLINE_AT: "2000",
    })
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))
    const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as {
      readonly childPid: number
    }
    trackProcessGroup(childPid)
    supervisor.kill("SIGKILL")
    await exit

    // 실행
    await writeFile(join(runDir, "release-exit"), "")
    const childExitPath = join(runDir, "child-exit.json")
    await waitForPath(childExitPath)

    // then: 시간 내 종료가 기록되고, 부트스트랩은 그룹과 슬롯을 유지한 채로 그 종료를 늦추지 않는다.
    expect(JSON.parse(await readFile(childExitPath, "utf8"))).toMatchObject({ code: 23, timedOut: false })
    // 프로세스 그룹의 종료에는 구독할 이벤트가 없으므로, 그 생존 여부는 유한 대기 중에서 다시 읽는다.
    let interval: ReturnType<typeof setInterval> | undefined
    try {
      await waitBounded(
        new Promise<void>((resolve) => {
          interval = setInterval(() => {
            if (!processGroupIsAlive(childPid)) resolve()
          }, 25)
        }),
        5_000,
        "bootstrap process group exit after the deadline crossed during publication",
      )
    } finally {
      clearInterval(interval)
    }
    untrackProcessGroup(childPid)
    expect(await slotAdmitsContender(runDir, 3_000)).toBe(true)
  })

  for (const enforcer of ["bootstrap", "supervisor"] as const) {
    test(`#given a POSIX grandchild ignoring TERM #when ${enforcer} acts alone #then the socket closes`, async () => {
      if (process.platform === "win32") return
      // given: 손자는 이 소켓만 소유하며, SIGTERM 핸들러를 설치한 후에 연결한다.
      const { runDir, clockPath, childExited, exitSocketAccepted } = await makeRun("with-stubborn-grandchild")
      const supervisor = launchSupervisor(runDir, clockPath, "posix")
      const exit = waitForExit(supervisor)
      await waitForPath(join(runDir, "child-started.json"))
      const { pid } = JSON.parse(await readFile(join(runDir, "grandchild.json"), "utf8")) as { readonly pid: number }
      const socket = await waitBounded(exitSocketAccepted, IC8_WAIT_MS, "grandchild socket connection")

      try {
        // when: 시계가 유예 마감에 도달할 때 정확히 하나의 enforcer를 살린다.
        if (enforcer === "bootstrap") {
          supervisor.kill("SIGKILL")
          await exit
        }
        await advanceClock(clockPath, 2_000)
        const childExitPath = join(runDir, "child-exit.json")
        await waitForPath(childExitPath)
        expect(JSON.parse(await readFile(childExitPath, "utf8"))).toMatchObject({ code: 0, timedOut: true })
        expect(socket.destroyed).toBe(false)
        if (enforcer === "supervisor") {
          const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as {
            readonly childPid: number
          }
          killFixturePid(childPid)
        }
        await advanceClock(clockPath, 3_000)

        // then: PID 소실이 아니라 피어 종료를 기다린다 (고아는 여전히 좀비일 수 있다).
        await waitBounded(childExited, 5_000, "SIGTERM-ignoring grandchild socket close")
        if (enforcer === "supervisor") {
          expect(await exit).toEqual({ code: 0, signal: null })
          const outcome = JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8"))
          expect(outcome).toMatchObject({ timedOut: true, childExit: { code: 0, signal: null } })
        }
      } finally {
        if (!socket.destroyed) {
          killFixturePid(pid)
          await waitBounded(childExited, 5_000, "grandchild socket cleanup")
        }
      }
    })
  }

  test("#given a model with a live grandchild #when the hard deadline arrives on injected Windows #then the model's whole tree is terminated", async () => {
    // 주차된 reflection 실행에 대한 런타임 회귀: child-exit가 한 시간 동안 작업을 계속하는 에이전트의 후손에 SIGTERM을 기록했다. 수정 전에는 model CLI만 죽었다. 주입된 win32 분기와 taskkill 픽스처는 모든 호스트에서 실행되므로 Linux와 macOS CI도 보호한다.
    const { runDir, clockPath, childExited } = await makeRun("with-grandchild")
    const supervisor = launchSupervisor(runDir, clockPath, "win32")
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))
    const grandchild = JSON.parse(await readFile(join(runDir, "grandchild.json"), "utf8")) as { readonly pid: number }
    trackProcessGroup(grandchild.pid)
    expect(processGroupIsAlive(grandchild.pid)).toBe(true)

    await advanceClock(clockPath, 2_000)
    await childExited
    const result = await exit

    expect(result).toEqual({ code: 0, signal: null })
    expect(processGroupIsAlive(grandchild.pid)).toBe(false)
    untrackProcessGroup(grandchild.pid)
  }, 60_000)

  for (const platform of IC8_PLATFORMS) {
    test(`#given the injected ${platform} branch #when the absolute deadline instants are advanced #then graceful and hard tree termination use those instants`, async () => {
      // 준비
      const { runDir, clockPath, childExited } = await makeRun("stubborn")
      const supervisor = launchSupervisor(runDir, clockPath, platform)
      const exit = waitForExit(supervisor)
      await waitForPath(join(runDir, "child-started.json"))
      expect(existsSync(join(runDir, "child-terminated.json"))).toBe(false)
      const nativeWindowsGraceWins = platform === "win32" && process.platform === "win32"

      // 실행
      await advanceClock(clockPath, 2_000)
      if (supervisor.pid === undefined) throw new Error("supervisor pid is required")
      if (platform === "win32") await waitForPath(join(runDir, `win32-graceful-${supervisor.pid}.json`))
      else {
        const { childPid } = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
        // 슈퍼바이저의 대신에 TERM이 전달되며, 부트스트랩 자체 타이머와 독립적이다.
        await waitForFilesystemState(
          runDir,
          async () =>
            (await readdir(runDir)).some(
              (name) => name.startsWith("posix-SIGTERM-") && name !== `posix-SIGTERM-${childPid}.json`,
            ) || undefined,
          IC8_WAIT_MS,
          "supervisor's group TERM",
        )
      }
      if (nativeWindowsGraceWins) {
        await childExited
        await waitForPath(join(runDir, "outcome.json"))
      }
      await advanceClock(clockPath, 3_000)
      await waitForPath(join(runDir, "outcome.json"))
      await Promise.all([exit, childExited])

      // 검사
      const outcome = JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8")) as Record<string, unknown>
      expect(outcome.timedOut).toBe(true)
      // Windows는 마감 시점에 모델의 전체 트리를 종료한다 (taskkill /T /F), CLI만이 아니라.
      if (platform === "win32") {
        const invocationPath = join(runDir, "taskkill-invocation.json")
        await waitForPath(invocationPath)
        const invocation = JSON.parse(await readFile(invocationPath, "utf8")) as { readonly args: string[] }
        expect(invocation.args.slice(-4)).toEqual(["/pid", expect.any(String), "/T", "/F"])
      } else {
        expect(existsSync(join(runDir, "taskkill-invocation.json"))).toBe(false)
      }
    }, 60_000)

    test(`#given the injected ${platform} branch and a released child #when the supervisor dies abruptly #then the bootstrap alone enforces the persisted deadline`, async () => {
      // 준비
      const { runDir, clockPath, childExited } = await makeRun("graceful")
      const supervisor = launchSupervisor(runDir, clockPath, platform)
      const exit = waitForExit(supervisor)
      await waitForPath(join(runDir, "child-started.json"))
      const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8")) as { readonly childPid: number }
      trackProcessGroup(ledger.childPid)

      // 실행
      supervisor.kill("SIGKILL")
      await exit
      expect(existsSync(join(runDir, "outcome.json"))).toBe(false)
      await advanceClock(clockPath, 2_000)
      await waitForPath(
        join(runDir, `${platform === "win32" ? "win32-graceful" : "posix-SIGTERM"}-${ledger.childPid}.json`),
      )
      await childExited
      if (platform === "posix") {
        await waitForPath(join(runDir, "child-exit.json"))
        await advanceClock(clockPath, 3_000)
        await waitForPath(join(runDir, `posix-SIGKILL-${ledger.childPid}.json`))
      }
      untrackProcessGroup(ledger.childPid)

      // 검사
      expect(existsSync(join(runDir, "outcome.json"))).toBe(false)
    }, 60_000)
  }
})

function slotPath(runDir: string): string {
  return join(runDir, "runtime", "locks", "reflection-run.slot-1.lock")
}

async function slotAdmitsContender(runDir: string, waitTimeoutMs = 0): Promise<boolean> {
  const contender = await createLockRecord("reflection-run")
  try {
    return await withLock(slotPath(runDir), contender, async () => true, { waitTimeoutMs })
  } catch (error) {
    if (error instanceof LockContentionError) return false
    throw error
  }
}

function killFixturePid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) throw new RangeError("fixture pid must be a positive integer")
  try {
    process.kill(pid, "SIGKILL")
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error
  }
}

async function settlementState(signal: Promise<unknown>): Promise<"resolved" | "rejected" | "pending"> {
  let state: "resolved" | "rejected" | "pending" = "pending"
  void signal.then(
    () => {
      state = "resolved"
    },
    () => {
      state = "rejected"
    },
  )
  await Promise.resolve()
  return state
}
