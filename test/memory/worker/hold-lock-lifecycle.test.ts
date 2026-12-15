// senpi omo-senpi `components/memory/worker/hold-lock-lifecycle.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import type { Server, Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  captureIdentity,
  killIfAlive,
  pidAlive,
  pidTerminalWithin,
  readPidFileWhenWritten,
  waitForFileToExist,
} from "./process-liveness.test-support"
import { remainingTestTime, useTestTimeout } from "../facts/test-deadline.test-support"

const holdLockFixture = join(import.meta.dir, "__fixtures__", "hold-lock.ts")

type ExitInfo = { readonly code: number | null; readonly signal: NodeJS.Signals | null }

function exitWithin(child: ChildProcess, boundMs: number): Promise<ExitInfo> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`child ${String(child.pid)} did not exit within ${boundMs}ms`)),
      boundMs,
    )
    child.once("exit", (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })
}

function waitForReady(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("lock holder never reported ready")), remainingTestTime())
    let output = ""
    const onData = (chunk: Buffer): void => {
      output += chunk.toString("utf8")
      if (!output.includes("held\n")) return
      clearTimeout(timer)
      child.stdout.off("data", onData)
      resolve()
    }
    child.stdout.on("data", onData)
    child.once("exit", () => reject(new Error("lock holder exited before readiness")))
  })
}

function listenOnLoopback(control: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    control.once("error", reject)
    control.listen(0, "127.0.0.1", () => {
      const address = control.address()
      if (address === null || typeof address === "string") return reject(new Error("control listener has no tcp port"))
      resolve(address.port)
    })
  })
}

describe("hold-lock fixture lifecycle", () => {
  test("exits on the parent-owned stdin EOF event", async () => {
    useTestTimeout(30_000)
    const root = await mkdtemp(join(tmpdir(), "omo-hold-lock-lifecycle-"))
    const child = spawn(process.execPath, [holdLockFixture, join(root, "finalize.lock")], {
      stdio: ["pipe", "pipe", "pipe"],
    })
    try {
      await waitForReady(child)
      const exit = exitWithin(child, remainingTestTime())
      child.stdin.end()
      expect((await exit).signal).toBeNull()
    } finally {
      child.kill("SIGKILL")
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)

  test("exits when ONLY the parent-owned control channel closes while stdin stays open", async () => {
    useTestTimeout(30_000)
    // stdin은 열린 상태로 둔다. CONTROL_PORT가 닫혀야 종료할 수 있다.
    const root = await mkdtemp(join(tmpdir(), "omo-hold-lock-control-"))
    const marker = join(root, "holder-exited.marker")
    const control = createServer()
    const connections = new Set<Socket>()
    control.on("connection", (socket) => connections.add(socket))
    const port = await listenOnLoopback(control)
    const child = spawn(process.execPath, [holdLockFixture, join(root, "control.lock")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CONTROL_PORT: String(port), EXIT_MARKER: marker },
    })
    try {
      await waitForReady(child)
      const exit = exitWithin(child, remainingTestTime())

      for (const socket of connections) socket.destroy()
      control.close()

      // 픽스처는 종료 전에 마커를 쓰므로 프로세스 종료 뒤에 읽을 수 있다.
      expect((await exit).signal).toBeNull()
      expect(existsSync(marker)).toBe(true)
    } finally {
      child.kill("SIGKILL")
      control.close()
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)

  test("an abruptly killed wrapper takes the ORIGINAL holder down with it", async () => {
    useTestTimeout(30_000)
    // 래퍼는 잠금 소유자의 PID를 기록하고 자신을 SIGKILL로 종료한다. 테스트는 그 소유자를 감시한다.
    const root = await mkdtemp(join(tmpdir(), "omo-hold-lock-abrupt-"))
    const holderPidPath = join(root, "holder.pid")
    const marker = join(root, "holder-exited.marker")
    const wrapperPath = join(root, "abrupt-wrapper.mjs")
    await writeFile(
      wrapperPath,
      `
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
const child = spawn(process.execPath, [process.env.HOLDER_FIXTURE, process.env.LOCK_PATH], { stdio: ["pipe", "pipe", "ignore"] })
child.stdout.on("data", (chunk) => {
  if (!chunk.toString().includes("held\\n")) return
  writeFileSync(process.env.HOLDER_PID_PATH, String(child.pid))
  process.kill(process.pid, "SIGKILL")
})
`,
      "utf8",
    )
    const wrapper = spawn(process.execPath, [wrapperPath], {
      stdio: ["ignore", "ignore", "ignore"],
      env: {
        ...process.env,
        HOLDER_FIXTURE: holdLockFixture,
        LOCK_PATH: join(root, "facts-runs.lock"),
        HOLDER_PID_PATH: holderPidPath,
        EXIT_MARKER: marker,
      },
    })
    // PID 파일 기록과 자체 종료 사이에 대기하지 않으므로 래퍼가 종료하기 전에 구독한다.
    const wrapperExit = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("wrapper did not terminate after holder readiness")),
        remainingTestTime(),
      )
      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        clearTimeout(timer)
        try {
          // Windows에서는 종료 신호가 아니라 종료 상태를 검사한다.
          if (process.platform === "win32") expect(code === null || typeof code === "number").toBe(true)
          else expect(signal).toBe("SIGKILL")
          resolve()
        } catch (error) {
          reject(error as Error)
        }
      }
      if (wrapper.exitCode !== null || wrapper.signalCode !== null) {
        onExit(wrapper.exitCode, wrapper.signalCode)
        return
      }
      wrapper.once("exit", onExit)
    })
    let holderIdentityForCleanup: import("./process-liveness.test-support").ProcessIdentity | null = null
    try {
      const holderPid = await readPidFileWhenWritten(holderPidPath, remainingTestTime())
      // PID를 읽은 뒤 신원을 확인해서 정리할 때 재사용된 PID를 건드리지 않는다.
      holderIdentityForCleanup = captureIdentity(holderPid)

      await wrapperExit

      // 래퍼 뒤에 소유자가 종료할 때까지 신원을 기준으로 기다린다. 좀비도 종료로 본다.
      if (holderIdentityForCleanup !== null) {
        expect({
          "lock holder exited": await pidTerminalWithin(holderIdentityForCleanup, remainingTestTime()),
        }).toEqual({ "lock holder exited": true })
      } else {
        expect(pidAlive(holderPid)).toBe(false)
      }
      // POSIX에서는 stdin EOF 처리기가 마커를 쓴다. Windows는 프로세스 트리를 종료하므로 이 처리기가 실행되지 않는다.
      if (process.platform !== "win32")
        expect({ "marker written": await waitForFileToExist(marker, remainingTestTime()) }).toEqual({
          "marker written": true,
        })
    } finally {
      wrapper.kill("SIGKILL")
      if (holderIdentityForCleanup !== null) killIfAlive(holderIdentityForCleanup)
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
