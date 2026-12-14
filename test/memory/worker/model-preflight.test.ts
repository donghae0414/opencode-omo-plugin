// senpi omo-senpi `components/memory/worker/model-preflight.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: opencode 2.5.1 실측대로 모델 목록은 한 줄에 `provider/model` 하나이다. 플러그인은 설정의 `-id` 항목으로 끈다.
// allow: SIZE_OK — 업스트림 테스트의 공유 픽스처와 시나리오를 함께 유지한다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:net"
import type { Server, Socket } from "node:net"

import { preflightMemoryModels } from "../../../src/memory/worker/model-preflight"
import type { MemoryModelChain } from "../../../src/memory/worker/memory-model-attempts"
import {
  identityMatches,
  killIfAlive,
  pidAlive,
  pidTerminalWithin,
  readPidFileWhenWritten,
  readPidOnce,
  readPidWhenWritten,
  waitForFileToExist,
} from "./process-liveness.test-support"
import { remainingTestTime, useTestTimeout } from "../facts/test-deadline.test-support"

const roots: string[] = []
/** finally에 들어오면 테스트 제한을 모두 썼을 수 있다. 남은 손자 프로세스에는 별도의 정리 시간을 쓴다. */
const HELPER_FAILSAFE_BOUND_MS = 5_000

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const candidates: MemoryModelChain = [
  { model: "extension-only/primary", thinking: "off" },
  { model: "builtin/fallback", thinking: "minimal" },
]

function withExtensions(chain: MemoryModelChain): MemoryModelChain {
  const [first, ...rest] = chain
  return [
    { ...first, loadExtensions: true },
    ...rest.map((candidate) => ({ ...candidate, loadExtensions: true as const })),
  ]
}

async function fixture(body: string): Promise<{
  readonly root: string
  readonly launch: { readonly command: string; readonly prefixArgs: readonly string[] }
  readonly config: string
}> {
  const root = await mkdtemp(join(tmpdir(), "memory-model-preflight-"))
  roots.push(root)
  const launcher = join(root, "fake-opencode.mjs")
  const config = join(root, "omo.jsonc")
  await writeFile(launcher, `${body}\n`, "utf8")
  await writeFile(config, "{}\n", "utf8")
  return { root, launch: { command: process.execPath, prefixArgs: [launcher] }, config }
}

// 이미 닫힌 서버를 finally에서 다시 닫지 않는다.
const closedControlServers = new WeakSet<Server>()

function closeControlChannel(control: Server, connections: Set<Socket>): void {
  if (closedControlServers.has(control)) return
  for (const socket of connections) socket.destroy()
  connections.clear()
  control.close()
  closedControlServers.add(control)
}

describe("preflightMemoryModels", () => {
  test("#given a previously seen config fingerprint #when it returns after an edit #then both catalogs are probed again", async () => {
    const item = await fixture(`
import { appendFileSync } from "node:fs"
appendFileSync(process.env.PROBE_LOG, JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}").plugins?.includes("-extension-only") ? "core\\n" : "extensions\\n")
process.stdout.write("builtin/fallback\\n")
`)
    const probeLog = join(item.root, "probes.log")
    const input = {
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH, PROBE_LOG: probeLog },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
      now: () => 1_000,
    }
    for (const mtime of [100, 101, 100]) {
      await utimes(item.config, mtime, mtime)
      expect((await preflightMemoryModels(input)).kind).toBe("filtered")
      expect((await preflightMemoryModels(input)).kind).toBe("filtered")
    }
    expect((await Bun.file(probeLog).text()).trim().split("\n")).toEqual([
      "core",
      "extensions",
      "core",
      "extensions",
      "core",
      "extensions",
    ])
  })

  test("#given a clean child catalog #when candidates are preflighted #then only child-visible candidates remain in order", async () => {
    const item = await fixture('process.stdout.write("builtin/fallback\\nother/model\\n")')

    const result = await preflightMemoryModels({
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    })

    expect(result).toEqual({
      kind: "filtered",
      candidates: [{ model: "builtin/fallback", thinking: "minimal" }],
      rejected: [{ model: "extension-only/primary", cause: "model_not_visible" }],
    })
  })

  test("#given the same launcher and config mtime #when preflight runs twice #then each child catalog is probed once", async () => {
    const item = await fixture(`
import { appendFileSync } from "node:fs"
appendFileSync(process.env.PROBE_LOG, JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}").plugins?.includes("-extension-only") ? "core\\n" : "extensions\\n")
process.stdout.write("builtin/fallback\\n")
`)
    const probeLog = join(item.root, "probes.log")
    const input = {
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH, PROBE_LOG: probeLog },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    }

    await preflightMemoryModels(input)
    await preflightMemoryModels(input)

    expect(await Bun.file(probeLog).text()).toBe("core\nextensions\n")
  })

  test("#given a fresh catalog that omits every candidate #when candidates are preflighted #then it degrades to reactive attempts and warns instead of failing closed", async () => {
    const item = await fixture('process.stdout.write("other/model\\n")')
    const warnings: string[] = []

    const result = await preflightMemoryModels({
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
      warn: (message, details) => warnings.push(`${message}: ${JSON.stringify(details)}`),
      now: () => 1_000,
    })

    expect(result).toEqual({ kind: "unavailable", candidates: withExtensions(candidates) })
    expect(warnings.join("\n")).toContain("omits every candidate")
  })

  test("#given a catalog that omits every candidate #when preflight runs fresh and then cached #then both verdicts preserve reactive attempts", async () => {
    const item = await fixture(`
import { appendFileSync } from "node:fs"
appendFileSync(process.env.PROBE_LOG, "probe\\n")
process.stdout.write("other/model\\n")
`)
    const probeLog = join(item.root, "probes.log")
    const input = {
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH, PROBE_LOG: probeLog },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
      now: () => 1_000,
    }
    const fresh = await preflightMemoryModels(input)

    const cached = await preflightMemoryModels(input)

    expect(fresh).toEqual({ kind: "unavailable", candidates: withExtensions(candidates) })
    expect(cached).toEqual({ kind: "unavailable", candidates: withExtensions(candidates) })
    expect(await Bun.file(probeLog).text()).toBe("probe\nprobe\n")
  })

  test("#given a cached negative catalog #when its ttl expires #then preflight probes again and observes newly visible credentials", async () => {
    const item = await fixture(`
import { appendFileSync, existsSync } from "node:fs"
appendFileSync(process.env.PROBE_LOG, "probe\\n")
process.stdout.write(existsSync(process.env.AUTH_READY) ? "builtin/fallback\\n" : "other/model\\n")
`)
    const probeLog = join(item.root, "probes.log")
    const authReady = join(item.root, "auth-ready")
    let now = 1_000
    const input = {
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH, PROBE_LOG: probeLog, AUTH_READY: authReady },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
      now: () => now,
    }
    expect((await preflightMemoryModels(input)).kind).toBe("unavailable")
    await writeFile(authReady, "ready\n", "utf8")
    now += 2 * 60_000

    const refreshed = await preflightMemoryModels(input)

    expect(refreshed).toEqual({
      kind: "filtered",
      candidates: [{ model: "builtin/fallback", thinking: "minimal" }],
      rejected: [{ model: "extension-only/primary", cause: "model_not_visible" }],
    })
    // 두 목록 캐시는 함께 만료되므로 각각 새로 조회한다.
    expect(await Bun.file(probeLog).text()).toBe("probe\nprobe\nprobe\nprobe\n")
  })

  test("#given a changed config mtime #when preflight runs again #then it refreshes the child catalog", async () => {
    const item = await fixture(`
import { appendFileSync } from "node:fs"
appendFileSync(process.env.PROBE_LOG, "probe\\n")
process.stdout.write("builtin/fallback\\n")
`)
    const probeLog = join(item.root, "probes.log")
    const input = {
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH, PROBE_LOG: probeLog },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    }
    await preflightMemoryModels(input)
    const before = await stat(item.config)
    await writeFile(item.config, "{\n}\n", "utf8")
    await Bun.sleep(1)
    const after = await stat(item.config)
    if (after.mtimeMs === before.mtimeMs) await writeFile(item.config, "{\n  // changed\n}\n", "utf8")

    await preflightMemoryModels(input)

    // 누락된 후보는 매 실행에서 두 목록을 조회한다.
    expect((await Bun.file(probeLog).text()).trim().split("\n")).toHaveLength(4)
  })

  test("#given a launcher whose grandchild holds the output pipes #when the probe times out #then it degrades without waiting for the grandchild", async () => {
    useTestTimeout(30_000)
    // 테스트가 소유한 제어 연결을 닫으면 두 자식이 모두 종료한다.
    // 래퍼가 종료한 뒤에도 손자 프로세스가 출력 파이프를 열어 둔다.
    const item = await fixture("")
    const wrapper = join(item.root, "wrapper.mjs")
    const grandchildScript = join(item.root, "grandchild.mjs")
    const wrapperPidPath = join(item.root, "wrapper.pid")
    const grandchildPidPath = join(item.root, "grandchild.pid")
    const grandchildConnectedPath = join(item.root, "grandchild.connected")
    await writeFile(
      wrapper,
      `
import { spawn } from "node:child_process"
import { connect } from "node:net"
import { writeFileSync } from "node:fs"
writeFileSync(process.env.WRAPPER_PID_PATH, String(process.pid))
const child = spawn(process.execPath, [process.env.GRANDCHILD_SCRIPT], { stdio: ["ignore", "inherit", "inherit"] })
writeFileSync(process.env.GRANDCHILD_PID_PATH, String(child.pid))
const control = connect({ host: "127.0.0.1", port: Number(process.env.CONTROL_PORT) })
control.once("close", () => process.exit(0))
control.once("error", () => process.exit(0))
`,
      "utf8",
    )
    await writeFile(
      grandchildScript,
      `
import { connect } from "node:net"
import { writeFileSync } from "node:fs"
writeFileSync(process.env.GRANDCHILD_PID_PATH, String(process.pid))
const control = connect({ host: "127.0.0.1", port: Number(process.env.CONTROL_PORT) })
control.once("connect", () => writeFileSync(process.env.GRANDCHILD_CONNECTED_PATH, "connected\\n"))
control.once("close", () => process.exit(0))
control.once("error", () => process.exit(0))
`,
      "utf8",
    )
    const control = createServer()
    const connections = new Set<Socket>()
    control.on("connection", (socket) => connections.add(socket))
    await new Promise<void>((resolve, reject) => {
      control.once("error", reject)
      control.listen(0, "127.0.0.1", resolve)
    })
    const address = control.address()
    if (address === null || typeof address === "string") throw new Error("control listener has no tcp port")
    let grandchildIdentityForCleanup: import("./process-liveness.test-support").ProcessIdentity | null = null
    try {
      // probe 시간 제한 안에 두 PID 파일이 모두 있어야 한다. 전체 제한은 느린 Windows 실행도 고려한다.
      const probeTimeoutMs = 1_000
      const outerBoundMs = process.platform === "win32" ? 10_000 : 2_500
      const startedAt = Date.now()
      const probe = preflightMemoryModels({
        candidates,
        launch: { command: process.execPath, prefixArgs: [wrapper] },
        env: {
          PATH: process.env.PATH,
          CONTROL_PORT: String(address.port),
          WRAPPER_PID_PATH: wrapperPidPath,
          GRANDCHILD_PID_PATH: grandchildPidPath,
          GRANDCHILD_CONNECTED_PATH: grandchildConnectedPath,
          GRANDCHILD_SCRIPT: grandchildScript,
        },
        otherPlugins: ["extension-only"],
        configSources: [{ path: item.config, exists: true }],
        timeoutMs: probeTimeoutMs,
      })

      const result = await Promise.race([
        probe,
        new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), outerBoundMs)),
      ])

      expect(result).toEqual({ kind: "unavailable", candidates })
      expect(Date.now() - startedAt).toBeLessThan(outerBoundMs)

      // 래퍼를 방치하지 않고 종료했는지 자기 PID 파일로 검사한다.
      const wrapperPid = await readPidFileWhenWritten(wrapperPidPath, remainingTestTime())
      expect(pidAlive(wrapperPid)).toBe(false)

      // POSIX에서는 래퍼가 죽어도 파이프를 잡은 손자가 남는다. 제어 연결을 닫아 그 손자도 종료한다.
      // Windows는 래퍼의 전체 프로세스 트리를 종료하므로 손자가 살아 있는 상태를 만들지 않는다.
      if (process.platform !== "win32") {
        const grandchildIdentity = await readPidWhenWritten(grandchildPidPath, remainingTestTime(), "grandchild.mjs")
        grandchildIdentityForCleanup = grandchildIdentity
        expect(identityMatches(grandchildIdentity) && pidAlive(grandchildIdentity.pid)).toBe(true)
        // PID 기록이 연결보다 먼저이므로, 소켓을 정리하기 전에 연결 완료 마커를 기다린다.
        expect({
          "grandchild connected marker written": await waitForFileToExist(grandchildConnectedPath, remainingTestTime()),
        }).toEqual({ "grandchild connected marker written": true })
        const helperClosures = [...connections].map(
          (socket) =>
            new Promise<void>((resolve) => {
              if (socket.destroyed) return resolve()
              socket.once("close", () => resolve())
            }),
        )
        closeControlChannel(control, connections)
        await Promise.all(helperClosures)
        expect({ "grandchild exited": await pidTerminalWithin(grandchildIdentity, remainingTestTime()) }).toEqual({
          "grandchild exited": true,
        })
      }
    } finally {
      // 어떤 검사에서 실패해도 손자 프로세스를 남기지 않는다.
      closeControlChannel(control, connections)
      const leaked = grandchildIdentityForCleanup ?? (await readPidOnce(grandchildPidPath, "grandchild.mjs"))
      if (leaked !== null) {
        killIfAlive(leaked)
        await pidTerminalWithin(leaked, HELPER_FAILSAFE_BOUND_MS)
      }
    }
  }, 30_000)

  test("#given a failed child catalog probe #when candidates are preflighted #then it warns and preserves reactive fallback behavior", async () => {
    const item = await fixture('process.stderr.write("probe failed"); process.exit(7)')
    const warnings: string[] = []

    const result = await preflightMemoryModels({
      candidates,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
      warn: (message, details) => warnings.push(`${message}: ${JSON.stringify(details)}`),
    })

    expect(result).toEqual({ kind: "unavailable", candidates })
    expect(warnings.join("\n")).toContain("exited with code 7")
  })

  // 표 파서는 구형 목록 형식의 모델 ID를 호환한다.
  test("#given a table catalog whose model column contains a slash #when candidates are preflighted #then the slashed model id stays visible", async () => {
    const item = await fixture(`process.stdout.write([
  "provider                    model                                                     context  max-out  thinking  images",
  "apitopia                    z-ai/glm-5.2-ultrafast-unlocked                           1M       131.1K   yes       no",
  "apitopia                    kimi-for-coding-highspeed                                 262.1K   65.5K    yes       yes",
].join("\\n") + "\\n")`)
    const slashed: MemoryModelChain = [
      { model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked", thinking: "off" },
      { model: "apitopia/kimi-for-coding-highspeed" },
    ]

    const result = await preflightMemoryModels({
      candidates: slashed,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    })

    expect(result).toEqual({
      kind: "filtered",
      candidates: slashed,
      rejected: [],
    })
  })

  test("#given a table catalog row whose provider column contains a slash #when candidates are preflighted #then that malformed row is not treated as a visible model", async () => {
    const item = await fixture(`process.stdout.write([
  "provider                    model                                                     context",
  "bad/provider                some-model                                                1M",
  "apitopia                    z-ai/glm-5.2-ultrafast-unlocked                           1M",
].join("\\n") + "\\n")`)
    const mixed: MemoryModelChain = [
      { model: "bad/provider/some-model" },
      { model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked" },
    ]

    const result = await preflightMemoryModels({
      candidates: mixed,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    })

    expect(result).toEqual({
      kind: "filtered",
      candidates: [{ model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked" }],
      rejected: [{ model: "bad/provider/some-model", cause: "model_not_visible" }],
    })
  })

  test("#given a headerless catalog listing a slashed model id #when candidates are preflighted #then the slashed model id stays visible", async () => {
    const item = await fixture('process.stdout.write("apitopia/z-ai/glm-5.2-ultrafast-unlocked\\nbuiltin/fallback\\n")')
    const headerless: MemoryModelChain = [
      { model: "apitopia/z-ai/glm-5.2-ultrafast-unlocked" },
      { model: "builtin/fallback", thinking: "minimal" },
    ]

    const result = await preflightMemoryModels({
      candidates: headerless,
      launch: item.launch,
      env: { PATH: process.env.PATH },
      otherPlugins: ["extension-only"],
      configSources: [{ path: item.config, exists: true }],
    })

    expect(result).toEqual({ kind: "filtered", candidates: headerless, rejected: [] })
  })
})
