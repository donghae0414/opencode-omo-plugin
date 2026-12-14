// senpi omo-senpi `components/memory/worker/senpi-command.test.ts`와 senpi-task `senpi-launcher` 테스트(oh-my-openagent ceec5ecc4b)를
// 이식했다. 바꾼 점: 현재 OpenCode 실행 파일, 제한된 PATH, win32 npm shim(`opencode.cmd`), 설치된 `@opencode/cli`, 실행 중인 entry,
// 명시적인 실행 명령을 검사한다. shim fixture의 패키지 모양은 실측한 `@opencode/cli` 2.5.1(`bin.opencode = "./bin/opencode.exe"`)이다.
// win32 분기는 platform 인자로만 확인한다. 실제 Windows에서는 실행하지 않았다. Senpi 패키지 루트 환경 검사는 옮기지 않았다.
import { afterEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveMemoryChildLaunch, resolveOpencodeLaunch, type OpencodeLaunchRuntime } from "../../../src/memory/worker/opencode-command"

const binary = process.platform === "win32" ? "opencode.exe" : "opencode"
const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

const runningOpencode = join(tmpdir(), "host", binary)
const interpreter = join(tmpdir(), "host", "bun")

function runtime(overrides: Partial<OpencodeLaunchRuntime>): OpencodeLaunchRuntime {
  return { execPath: interpreter, platform: "linux", argv: [interpreter], which: () => null, resolveInstalledCli: () => null, ...overrides }
}

async function root() {
  const dir = await mkdtemp(join(tmpdir(), "memory-opencode-launch-"))
  roots.push(dir)
  return dir
}

/** npm 전역 설치 모양이다: `<prefix>/opencode.cmd`와 `<prefix>/node_modules/@opencode/cli`. */
async function npmShim(bin: string) {
  const prefix = await root()
  const packageRoot = join(prefix, "node_modules", "@opencode", "cli")
  await mkdir(join(packageRoot, "bin"), { recursive: true })
  await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "@opencode/cli", version: "2.5.1", bin: { opencode: bin } }))
  await writeFile(join(packageRoot, bin), "")
  await writeFile(join(prefix, "opencode.cmd"), "")
  return { shim: join(prefix, "opencode.cmd"), packageRoot }
}

test("#given the running executable is OpenCode and PATH carries another one #when resolved #then the child is the running executable", () => {
  const expectedPath = join(tmpdir(), "another-install")
  const result = resolveOpencodeLaunch({ PATH: expectedPath }, runtime({ execPath: runningOpencode, which: () => join(expectedPath, binary) }))
  expect(result).toEqual({ command: runningOpencode, prefixArgs: [] })
})

test("#given the running executable is OpenCode and PATH is empty #when resolved #then it still launches itself", () => {
  expect(resolveOpencodeLaunch({ PATH: "" }, runtime({ execPath: runningOpencode }))).toEqual({ command: runningOpencode, prefixArgs: [] })
})

test("#given the host is not OpenCode #when resolved #then lookup uses the supplied PATH", () => {
  const expectedPath = join(tmpdir(), "fixture-bin")
  const launch = resolveOpencodeLaunch({ PATH: expectedPath }, runtime({
    which: (command, path) => {
      expect([command, path]).toEqual(["opencode", expectedPath])
      return join(expectedPath, binary)
    },
  }))
  expect(launch).toEqual({ command: join(expectedPath, binary), prefixArgs: [] })
})

test("#given win32 and PATH resolves an npm opencode.cmd shim #when resolved #then the child is the package's declared native bin, never the .cmd", async () => {
  const { shim, packageRoot } = await npmShim("./bin/opencode.exe")
  const launch = resolveOpencodeLaunch({ PATH: "x" }, runtime({ platform: "win32", which: () => shim }))
  expect(launch).toEqual({ command: join(packageRoot, "bin", "opencode.exe"), prefixArgs: [] })
})

test("#given win32 and an npm shim whose package declares a JS bin #when resolved #then the running interpreter keeps the CLI as its prefix", async () => {
  const { shim, packageRoot } = await npmShim("./bin/opencode.js")
  const launch = resolveOpencodeLaunch({ PATH: "x" }, runtime({ platform: "win32", which: () => shim }))
  expect(launch).toEqual({ command: interpreter, prefixArgs: [join(packageRoot, "bin", "opencode.js")] })
})

test("#given win32 and only an opencode.cmd shim on PATH #when the bare name misses #then the .cmd lookup is normalized", async () => {
  const { shim, packageRoot } = await npmShim("./bin/opencode.exe")
  const launch = resolveOpencodeLaunch({ PATH: "x" }, runtime({ platform: "win32", which: (command) => (command === "opencode.cmd" ? shim : null) }))
  expect(launch).toEqual({ command: join(packageRoot, "bin", "opencode.exe"), prefixArgs: [] })
})

test("#given win32 and a shim with no package beside it #when resolved #then it falls back to the installed CLI", async () => {
  const prefix = await root()
  const installed = join(prefix, "installed", "opencode.exe")
  const launch = resolveOpencodeLaunch({ PATH: "x" }, runtime({
    platform: "win32",
    which: () => join(prefix, "opencode.cmd"),
    resolveInstalledCli: () => installed,
  }))
  expect(launch).toEqual({ command: installed, prefixArgs: [] })
})

test("#given no OpenCode on PATH and no installed CLI #when the running entry exists #then the interpreter runs that entry", async () => {
  const entry = join(await root(), "cli.ts")
  await writeFile(entry, "")
  expect(resolveOpencodeLaunch({ PATH: "" }, runtime({ argv: [interpreter, entry] }))).toEqual({ command: interpreter, prefixArgs: [entry] })
})

// omo `senpi-command.ts:43-48`: 설치된 CLI가 실행 중인 entry보다 먼저이다.
test("#given an installed CLI and an existing running entry #when resolved #then the installed CLI wins", async () => {
  const dir = await root()
  const entry = join(dir, "cli.ts")
  await writeFile(entry, "")
  const installed = join(dir, "installed", binary)
  expect(resolveOpencodeLaunch({ PATH: "" }, runtime({ argv: [interpreter, entry], resolveInstalledCli: () => installed })))
    .toEqual({ command: installed, prefixArgs: [] })
})

test("#given no OpenCode executable #when resolved #then it fails instead of launching a bare interpreter", () => {
  expect(() => resolveOpencodeLaunch({ PATH: "" }, runtime({ argv: [interpreter, "relative-entry.ts"] })))
    .toThrow("Unable to resolve a runnable opencode launcher")
})

test.skipIf(process.platform === "win32")("#given a real restricted PATH with an OpenCode fixture #when launched #then the command prints its version", async () => {
  const dir = await root()
  const executable = join(dir, binary)
  await writeFile(executable, `#!/bin/sh
[ "$1" = --version ] || exit 2
printf '%s\n' 2.5.1
`, { mode: 0o700 })
  const env = { ...process.env, PATH: dir }
  const launch = resolveOpencodeLaunch(env)
  expect(launch).toEqual({ command: executable, prefixArgs: [] })
  const child = Bun.spawnSync([launch.command, ...launch.prefixArgs, "--version"], { env })
  expect(child.exitCode).toBe(0)
  expect(child.stdout.toString().trim()).toMatch(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/)
})

test("#given an explicit OpenCode command with prefix args #when resolved #then it never needs PATH", () => {
  expect(resolveMemoryChildLaunch({ opencodeCommand: process.execPath, opencodePrefixArgs: ["fixture.ts"], env: { PATH: "" } }))
    .toEqual({ command: process.execPath, prefixArgs: ["fixture.ts"] })
})
