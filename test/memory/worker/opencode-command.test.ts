// senpi omo-senpi `components/memory/worker/senpi-command.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점: 현재 OpenCode 실행 파일, 제한된 PATH, 명시적인 실행 명령을 검사한다. Senpi 패키지 검색과 패키지 루트 환경 검사는 옮기지 않았다.
import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveMemoryChildLaunch, resolveOpencodeLaunch } from "../../../src/memory/worker/opencode-command"

const binary = process.platform === "win32" ? "opencode.exe" : "opencode"
const roots: string[] = []
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))))

const runningOpencode = join(tmpdir(), "host", binary)

test("#given the running executable is OpenCode and PATH carries another one #when resolved #then the child is the running executable", () => {
  const expectedPath = join(tmpdir(), "another-install")
  const result = resolveOpencodeLaunch({ PATH: expectedPath }, {
    execPath: runningOpencode,
    which: () => join(expectedPath, binary),
  })
  expect(result).toEqual({ command: runningOpencode, prefixArgs: [] })
})

test("#given the running executable is OpenCode and PATH is empty #when resolved #then it still launches itself", () => {
  expect(resolveOpencodeLaunch({ PATH: "" }, { execPath: runningOpencode, which: () => null }))
    .toEqual({ command: runningOpencode, prefixArgs: [] })
})

test("#given the host is not OpenCode #when resolved #then lookup uses the supplied PATH", () => {
  const expectedPath = join(tmpdir(), "fixture-bin")
  const launch = resolveOpencodeLaunch({ PATH: expectedPath }, {
    execPath: process.execPath,
    which: (command, path) => {
      expect([command, path]).toEqual(["opencode", expectedPath])
      return join(expectedPath, binary)
    },
  })
  expect(launch).toEqual({ command: join(expectedPath, binary), prefixArgs: [] })
})

test("#given no OpenCode executable #when resolved #then it fails instead of launching a bare interpreter", () => {
  expect(() => resolveOpencodeLaunch({ PATH: "" }, { execPath: process.execPath, which: () => null }))
    .toThrow("Unable to resolve a runnable opencode launcher")
})

test.skipIf(process.platform === "win32")("#given a real restricted PATH with an OpenCode fixture #when launched #then the command prints its version", async () => {
  const root = await mkdtemp(join(tmpdir(), "memory-opencode-launch-"))
  roots.push(root)
  const executable = join(root, binary)
  await writeFile(executable, `#!/bin/sh
[ "$1" = --version ] || exit 2
printf '%s\n' 2.5.1
`, { mode: 0o700 })
  const env = { ...process.env, PATH: root }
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
