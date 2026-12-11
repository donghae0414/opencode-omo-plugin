import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { pathToFileURL } from "node:url"
import { LspClient } from "../../src/lsp/client"
import type { ServerWithSource } from "../../src/lsp/config-loader"
import type { DiagnosticsClock } from "../../src/lsp/diagnostic-freshness"
import { JsonRpcConnection } from "../../src/lsp/json-rpc-connection"
import { LspManager } from "../../src/lsp/manager"
import { LSP_TOOLS } from "../../src/lsp/tools"

const SERVER: ServerWithSource = {
  id: "fake", extensions: [".ts"], command: [process.execPath], priority: 1, source: "global",
}
const OLD = {
  severity: 1, message: "old error", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
}
const CURRENT = { ...OLD, message: "new error" }

class ManualClock implements DiagnosticsClock {
  private time = 0
  private readonly timers = new Map<() => void, number>()
  private readonly scheduled = new Map<number, () => void>()
  readonly now = () => this.time
  readonly schedule = (delay: number, callback: () => void) => {
    const at = this.time + delay
    this.timers.set(callback, at)
    this.scheduled.get(at)?.()
    return () => { this.timers.delete(callback) }
  }
  at(time: number): Promise<"waiting"> {
    if ([...this.timers.values()].includes(time)) return Promise.resolve("waiting")
    const signal = Promise.withResolvers<"waiting">()
    this.scheduled.set(time, () => {
      signal.resolve("waiting")
      this.scheduled.delete(time)
    })
    return signal.promise
  }
  advanceTo(time: number) {
    this.time = time
    for (const [callback, at] of this.timers) {
      if (at <= time) callback()
    }
  }
}

class WireClient extends LspClient {
  private readonly input = new PassThrough()
  private readonly output = new PassThrough()
  readonly peer = new JsonRpcConnection(this.output, this.input)

  override async start() {
    this.peer.onRequest("shutdown", () => null)
    this.peer.listen()
    this.attachConnection(this.input, this.output)
  }
  override async initialize() {}
  override isAlive() { return this.connection !== null }
  override async stop() {
    await super.stop()
    this.peer.dispose()
    this.input.destroy()
    this.output.destroy()
  }
}

async function fixture() {
  const tool = LSP_TOOLS.find(tool => tool.name === "lsp_diagnostics")
  if (!tool) throw new Error("lsp_diagnostics is not registered")
  const directory = await mkdtemp(join(tmpdir(), "omo-lsp-freshness-"))
  const clock = new ManualClock()
  const client = new WireClient(directory, SERVER, clock)
  const manager = new LspManager({ clientFactory: () => client })
  const filePath = join(directory, "main.ts")
  await writeFile(join(directory, "package.json"), "{}")
  await writeFile(filePath, "old content")

  return {
    clock, filePath, peer: client.peer, directory,
    diagnose: (path = filePath) => tool.execute({ filePath: path }, { manager, directory, servers: [SERVER] }),
    publish: (diagnostics: readonly typeof OLD[], version?: number) =>
      client.peer.sendNotification("textDocument/publishDiagnostics", { uri: pathToFileURL(filePath).href, diagnostics, version }),
    async [Symbol.asyncDispose]() {
      try {
        await manager.stopAll()
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },
  }
}

async function openWithError(run: Awaited<ReturnType<typeof fixture>>) {
  const opened = Promise.withResolvers<void>()
  run.peer.onNotification("textDocument/didOpen", () => opened.resolve())
  const result = run.diagnose()
  await opened.promise
  await run.publish([OLD], 1)
  expect((await result).content).toContain(OLD.message)
}

test("an old-version publish after didChange does not stand in for fresh diagnostics at the deadline", async () => {
  await using run = await fixture()
  await openWithError(run)
  await writeFile(run.filePath, "changed content")
  const changed = Promise.withResolvers<void>()
  run.peer.onNotification("textDocument/didChange", () => changed.resolve())

  const result = run.diagnose()
  await changed.promise
  await run.publish([OLD], 1)
  expect(await Promise.race([run.clock.at(3_000), result])).toBe("waiting")
  run.clock.advanceTo(3_000)

  expect(await result).toMatchObject({
    content: expect.stringContaining("No fresh diagnostics received"),
    metadata: { errorKind: "freshness_timeout", diagnostics: [], totalDiagnostics: 0 },
  })
})

test("the current version's push wins over an out-of-order old publish", async () => {
  await using run = await fixture()
  await openWithError(run)
  await writeFile(run.filePath, "changed content")
  const published = Promise.withResolvers<void>()
  run.peer.onNotification("textDocument/didChange", () => {
    // 두 알림을 같은 순서로 전송한다. 이전 버전은 최신 결과를 덮어쓰면 안 된다.
    void Promise.all([run.publish([CURRENT], 2), run.publish([OLD], 1)]).then(() => published.resolve(), published.reject)
  })

  const result = run.diagnose()
  await published.promise

  expect((await result).content).toContain(CURRENT.message)
})

test("a versionless publish restarts the 250ms quiet period", async () => {
  await using run = await fixture()
  const opened = Promise.withResolvers<void>()
  run.peer.onNotification("textDocument/didOpen", () => opened.resolve())
  const result = run.diagnose()
  await opened.promise
  await run.publish([OLD])
  expect(await Promise.race([run.clock.at(250), result])).toBe("waiting")

  run.clock.advanceTo(200)
  await run.publish([CURRENT])
  run.clock.advanceTo(250)
  expect(await Promise.race([run.clock.at(450), result])).toBe("waiting")
  run.clock.advanceTo(450)

  expect((await result).content).toContain(CURRENT.message)
})

test("pull is retried after a transient RPC error and returns the full report", async () => {
  await using run = await fixture()
  const requested = Promise.withResolvers<void>()
  run.peer.onRequest("textDocument/diagnostic", () => {
    requested.resolve()
    throw new Error("not ready")
  })

  const result = run.diagnose()
  await requested.promise
  run.peer.onRequest("textDocument/diagnostic", () => ({ kind: "full", items: [CURRENT] }))
  run.clock.advanceTo(250)

  expect((await result).content).toContain(CURRENT.message)
})

test("an in-flight pull can answer after the retry interval", async () => {
  await using run = await fixture()
  const requested = Promise.withResolvers<void>()
  const report = Promise.withResolvers<{ items: (typeof CURRENT)[] }>()
  run.peer.onRequest("textDocument/diagnostic", () => {
    run.peer.onRequest("textDocument/diagnostic", () => null)
    requested.resolve()
    return report.promise
  })

  const result = run.diagnose()
  await requested.promise
  run.clock.advanceTo(300)
  report.resolve({ items: [CURRENT] })

  expect(await Promise.race([result, run.clock.at(550)])).toMatchObject({
    content: expect.stringContaining(CURRENT.message),
  })
})

test("a silent push-only document is clean at the deadline only if it has never published", async () => {
  await using run = await fixture()
  await openWithError(run)
  await writeFile(run.filePath, "changed content")
  const previous = run.diagnose()
  expect(await Promise.race([previous, run.clock.at(250), run.clock.at(3_000)])).toBe("waiting")
  run.clock.advanceTo(3_000)
  expect((await previous).metadata.errorKind).toBe("freshness_timeout")

  const silent = join(run.directory, "silent.ts")
  await writeFile(silent, "no errors")
  const result = run.diagnose(silent)
  expect(await Promise.race([result, run.clock.at(3_250), run.clock.at(6_000)])).toBe("waiting")
  run.clock.advanceTo(6_000)

  expect(await result).toMatchObject({
    content: "No diagnostics found",
    metadata: { diagnostics: [], totalDiagnostics: 0 },
  })
})

test("a fresh versionless publish is returned at the deadline before its quiet period ends", async () => {
  await using run = await fixture()
  const result = run.diagnose()
  expect(await Promise.race([result, run.clock.at(250), run.clock.at(3_000)])).toBe("waiting")
  run.clock.advanceTo(2_900)
  await run.publish([CURRENT])
  expect(await Promise.race([result, run.clock.at(3_000)])).toBe("waiting")
  run.clock.advanceTo(3_000)

  expect((await result).content).toContain(CURRENT.message)
})

test("directory diagnostics checks all files with at most four concurrent pulls", async () => {
  await using run = await fixture()
  await Promise.all(["one", "two", "three", "four", "five"].map(name => writeFile(join(run.directory, `${name}.ts`), name)))
  const fullBatch = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const checked = new Set<unknown>()
  let active = 0
  let peak = 0
  run.peer.onRequest("textDocument/diagnostic", async (params) => {
    checked.add(JSON.stringify(params))
    active += 1
    peak = Math.max(peak, active)
    if (active === 4) fullBatch.resolve()
    await finish.promise
    active -= 1
    return { items: [CURRENT] }
  })

  const result = run.diagnose(run.directory)
  await fullBatch.promise
  finish.resolve()

  expect((await result).content).toContain("Total diagnostics: 6")
  expect(checked.size).toBe(6)
  expect(peak).toBe(4)
})
