// senpi omo-senpi `components/memory/worker/memory-run-supervisor.integration.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// allow: SIZE_OK — 상위 테스트의 독립된 시나리오와 동기화 도우미를 같은 파일에 둔다.
// 바꾼 점: 실제 플러그인 supervisor 경로를 쓴다. 주석은 한국어로 쓴다.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { readFile, readdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { rmEfaultTolerant } from "../teardown.test-support"
import { windowsTreeKillArgs } from "../core/concurrency/windows-process-tree.mjs"
import { makeSupervisorRun } from "./supervisor-manifest.test-support"
import { advanceTestClock, createTestClock, waitForFilesystemState } from "./supervisor-test-signals"

// 각 시나리오는 실제 Bun supervisor, bootstrap, 모델 자식과 Git을 구동한다. 부하가 큰 CI에서는 기본 5초가 모자란다. 검사는 이벤트로 진행한다.
const WAIT_MS = 60_000
setDefaultTimeout(WAIT_MS)

const supervisorPath = join(import.meta.dir, "../../../src/memory/worker/memory-run-supervisor.ts")
const parentFixture = join(import.meta.dir, "__fixtures__", "supervisor-parent.ts")
const roots: string[] = []
const processGroups = new Set<number>()
const WINDOWS_CLEANUP_RACE_CODES = new Set(["EBUSY", "ENOTEMPTY", "EPERM"])

// Windows가 종료한 프로세스의 파일 핸들을 비동기로 닫으므로 바로 지우면 EBUSY가 날 수 있다. 재시도 시간을 제한한다. 알려진 정리 경합만 허용하고 다른 오류는 보고한다.
async function removeRoot(root: string): Promise<void> {
  try {
    await rmEfaultTolerant(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })
  } catch (error) {
    if (
      process.platform === "win32" &&
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      WINDOWS_CLEANUP_RACE_CODES.has(error.code)
    )
      return
    throw error
  }
}

interface Outcome {
  readonly version: 1
  readonly runId: string
  readonly attempt?: number
  readonly childExit: { readonly code: number | null; readonly signal: string | null }
  readonly timedOut: boolean
}

const makeRun = (options: Parameters<typeof makeSupervisorRun>[1]) => makeSupervisorRun(roots, options)

function launchSupervisor(runDir: string): ChildProcess {
  const clockPath = join(runDir, "clock-events")
  const child = spawn(process.execPath, [supervisorPath, runDir], {
    windowsHide: true,
    detached: true,
    stdio: "ignore",
    env: existsSync(clockPath)
      ? {
          ...process.env,
          OMO_MEMORY_SUPERVISOR_ALLOW_TEST_SEAMS: "1",
          OMO_MEMORY_SUPERVISOR_CLOCK_PATH: clockPath,
        }
      : process.env,
  })
  // 각 supervisor를 추적한다. Windows에서 정리할 때 확인한 PID 목록으로 supervisor, bootstrap, 모델 자식을 종료한 뒤 실행 디렉터리를 지운다.
  if (child.pid !== undefined) processGroups.add(child.pid)
  return child
}

async function advanceClock(runDir: string, value: number): Promise<void> {
  await advanceTestClock(join(runDir, "clock-events"), value)
}

async function waitForPath(path: string, timeoutMs = WAIT_MS): Promise<void> {
  await waitForFilesystemState(dirname(path), () => (existsSync(path) ? true : undefined), timeoutMs, path)
}

async function waitForLedgerChild(runDir: string): Promise<{ readonly childPid: number }> {
  const path = join(runDir, "ledger.json")
  return await waitForFilesystemState(
    runDir,
    async () => {
      const value = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>
      return typeof value.childPid === "number" ? { childPid: value.childPid } : undefined
    },
    WAIT_MS,
    "child identity",
  )
}

async function readOutcome(runDir: string): Promise<Outcome> {
  await waitForPath(join(runDir, "outcome.json"))
  return JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8")) as Outcome
}

async function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`waited ${WAIT_MS}ms for process exit`)), WAIT_MS)
    child.once("error", reject)
    child.once("close", (code, signal) => {
      clearTimeout(timeout)
      resolve({ code, signal })
    })
  })
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  process.kill(process.platform === "win32" ? pid : -pid, signal)
}

function groupIsAlive(pid: number): boolean {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, 0)
    return true
  } catch (error) {
    // EPERM은 프로세스가 존재하지만 신호를 보낼 수 없다는 뜻이다. isProcessAlive와 같이 이를 생존으로 본다. ESRCH처럼 프로세스가 없을 때만 종료로 본다.
    if (error instanceof Error && "code" in error && error.code === "EPERM") return true
    return false
  }
}

// Windows에서 signalGroup은 프로세스 하나만 종료한다. 실행 디렉터리를 지우려면 트리 전체를 종료한다.
function killTree(pid: number): void {
  if (process.platform === "win32") {
    const args = windowsTreeKillArgs(pid)
    if (args.length > 0) spawnSync("taskkill", args, { stdio: "ignore", windowsHide: true })
    return
  }
  signalGroup(pid, "SIGKILL")
}

afterEach(async () => {
  for (const pid of processGroups) {
    try {
      killTree(pid)
    } catch {
      continue
    }
  }
  processGroups.clear()
  await Promise.all(roots.splice(0).map(removeRoot))
})

describe("memory run supervisor", () => {
  test("#given an unrelated active handle #when the durable outcome is published #then the standalone supervisor exits", async () => {
    // 준비
    const runDir = await makeRun({ mode: "inspect" })
    const keepalivePath = join(import.meta.dir, "__fixtures__", "supervisor-keepalive.ts")
    const supervisor = spawn(process.execPath, [keepalivePath, runDir], {
      windowsHide: true,
      detached: true,
      stdio: "ignore",
    })
    if (supervisor.pid !== undefined) processGroups.add(supervisor.pid)
    const exit = waitForExit(supervisor)

    // 실행
    const outcome = await readOutcome(runDir)

    // 검사
    expect(outcome.childExit).toEqual({ code: 23, signal: null })
    await expect(exit).resolves.toEqual({ code: 0, signal: null })
  }, 60_000)

  test("#given a retryable model miss and a next attempt #when the supervisor publishes the outcome #then the ledger advances first", async () => {
    // 준비
    const runDir = await makeRun({
      mode: "model-not-found",
      nextAttempt: { attempt: 2, model: "omo-mock/mock-1", thinking: "minimal" },
    })

    // 실행
    const supervisor = launchSupervisor(runDir)
    const exit = await waitForExit(supervisor)
    const ledger = JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))
    const outcome = JSON.parse(await readFile(join(runDir, "outcome.json"), "utf8")) as Outcome

    // 검사
    expect(exit).toEqual({ code: 0, signal: null })
    expect(ledger).toMatchObject({
      attempt: 2,
      model: "omo-mock/mock-1",
      thinking: "minimal",
      launching: true,
    })
    expect(outcome).toMatchObject({ attempt: 1, childExit: { code: 1 }, timedOut: false })
  }, 60_000)

  test("#given a fixture launch manifest #when supervised #then identity is durable before the command starts and the outcome is published once", async () => {
    // 준비
    const runDir = await makeRun({ mode: "inspect" })

    // 실행
    const supervisor = launchSupervisor(runDir)
    const exit = waitForExit(supervisor)
    const outcome = await readOutcome(runDir)
    await exit

    // 검사
    const observation = JSON.parse(await readFile(join(runDir, "child-observation.json"), "utf8")) as Record<
      string,
      unknown
    >
    expect(observation.pid).toBe(supervisor.pid)
    expect(typeof observation.processStart === "string" || observation.processStart === null).toBe(true)
    expect(typeof observation.childPid).toBe("number")
    expect(typeof observation.childProcessStart === "string" || observation.childProcessStart === null).toBe(true)
    expect(outcome).toMatchObject({
      version: 1,
      runId: "run-a",
      childExit: { code: 23, signal: null },
      timedOut: false,
    })
    expect(existsSync(join(runDir, "launch.json"))).toBe(false)
    expect((await readdir(runDir)).filter((name) => name === "outcome.json")).toEqual(["outcome.json"])
  }, 60_000)

  test("#given a detached supervisor launched by a parent #when the parent is killed #then the supervisor still publishes the child outcome", async () => {
    // 준비
    const runDir = await makeRun({ mode: "inspect" })
    const parent = spawn(process.execPath, [parentFixture, supervisorPath, runDir], {
      stdio: ["pipe", "pipe", "inherit"],
      windowsHide: true,
    })
    const parentExit = waitForExit(parent)
    const ready = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`waited ${WAIT_MS}ms for parent launch receipt`)), WAIT_MS)
      parent.stdout?.once("data", (chunk) => {
        clearTimeout(timeout)
        resolve(String(chunk))
      })
    })
    expect(JSON.parse(ready)).toHaveProperty("supervisorPid")

    // 실행
    parent.kill("SIGKILL")
    await parentExit
    const outcome = await readOutcome(runDir)

    // 검사
    expect(outcome.childExit).toEqual({ code: 23, signal: null })
  }, 60_000)

  test("#given a bootstrap waiting for release #when its parent pipe closes #then it exits without starting the manifest command", async () => {
    // 준비
    const runDir = await makeRun({ mode: "inspect" })
    const bootstrap = spawn(process.execPath, [supervisorPath, "--child-bootstrap", runDir], {
      windowsHide: true,
      detached: true,
      stdio: ["pipe", "ignore", "ignore", "ignore"],
    })
    const exit = waitForExit(bootstrap)

    // 실행
    bootstrap.stdin?.end()
    const result = await exit

    // 검사
    expect(result).toEqual({ code: 0, signal: null })
    expect(existsSync(join(runDir, "child-observation.json"))).toBe(false)
    expect(existsSync(join(runDir, "child-started.json"))).toBe(false)
  }, 60_000)

  test("#given a released child #when the supervisor is killed abruptly #then the recorded live process group can be terminated", async () => {
    // 준비
    const runDir = await makeRun({ mode: "graceful" })
    const supervisor = launchSupervisor(runDir)
    const supervisorExit = waitForExit(supervisor)
    const { childPid } = await waitForLedgerChild(runDir)
    processGroups.add(childPid)
    await waitForPath(join(runDir, "child-started.json"))

    // 실행
    supervisor.kill("SIGKILL")
    await supervisorExit
    if (process.platform === "win32") killTree(childPid)
    else {
      expect(groupIsAlive(childPid)).toBe(true)
      signalGroup(childPid, "SIGTERM")
      await waitForPath(join(runDir, "child-terminated.json"))
    }

    // 검사
    expect(existsSync(join(runDir, "outcome.json"))).toBe(false)
    expect(JSON.parse(await readFile(join(runDir, "ledger.json"), "utf8"))).toMatchObject({ childPid })
  }, 60_000)

  test("#given a child that exits during termination grace #when the absolute deadline arrives #then timeout preserves the child's exit status", async () => {
    // 준비
    const runDir = await makeRun({ mode: "graceful", hardDeadlineAt: 2_000, terminationGraceMs: 2_000 })
    await createTestClock(runDir, 1_000)

    // 실행
    const supervisor = launchSupervisor(runDir)
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))
    await advanceClock(runDir, 2_000)
    if (process.platform !== "win32") await waitForPath(join(runDir, "child-exit.json"))
    await advanceClock(runDir, 4_000)
    const outcome = await readOutcome(runDir)
    await exit

    // 검사
    expect(outcome.timedOut).toBe(true)
    if (process.platform !== "win32") {
      expect(outcome.childExit).toEqual({ code: 0, signal: null })
      expect(existsSync(join(runDir, "child-terminated.json"))).toBe(true)
    }
  }, 60_000)

  // Windows는 기한에 도달하면 모델 트리 전체를 종료한다. 자식은 종료를 늦출 수 없다.
  test.skipIf(process.platform === "win32")(
    "#given the deadline fired #when the clock steps back before the child closes #then child-exit still records timedOut",
    async () => {
      // 준비
      const runDir = await makeRun({ mode: "held-exit", hardDeadlineAt: 2_000, terminationGraceMs: 60_000 })
      await createTestClock(runDir, 1_000)

      // 실행
      const supervisor = launchSupervisor(runDir)
      const exit = waitForExit(supervisor)
      await waitForPath(join(runDir, "child-started.json"))
      await advanceClock(runDir, 2_000)
      await waitForPath(join(runDir, "child-terminated.json"))
      await advanceClock(runDir, 1_500)
      await writeFile(join(runDir, "release-exit"), "")
      await readOutcome(runDir)
      await exit

      // 검사
      const childExit = JSON.parse(await readFile(join(runDir, "child-exit.json"), "utf8")) as Record<string, unknown>
      expect(childExit).toMatchObject({ code: 0, signal: null, timedOut: true })
    },
  )

  test("#given a child that ignores SIGTERM #when termination grace expires #then the process group is killed", async () => {
    // 준비
    const runDir = await makeRun({ mode: "stubborn", hardDeadlineAt: 2_000, terminationGraceMs: 100 })
    await createTestClock(runDir, 1_000)

    // 실행
    const supervisor = launchSupervisor(runDir)
    const exit = waitForExit(supervisor)
    await waitForPath(join(runDir, "child-started.json"))
    await advanceClock(runDir, 2_000)
    if (process.platform !== "win32") await waitForPath(join(runDir, "child-terminated.json"))
    await advanceClock(runDir, 2_100)
    const outcome = await readOutcome(runDir)
    await exit

    // 검사
    expect(outcome.timedOut).toBe(true)
    if (process.platform !== "win32") {
      expect(outcome.childExit).toEqual({ code: null, signal: "SIGKILL" })
      expect(existsSync(join(runDir, "child-terminated.json"))).toBe(true)
    }
  }, 60_000)
})
