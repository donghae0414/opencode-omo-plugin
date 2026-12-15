// senpi omo-senpi `automount-trap.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 파일 시스템과 홈 디렉터리 함수를 쓴다.

import { spyOn } from "bun:test"
import * as nodeFs from "node:fs"
import * as nodeFsPromises from "node:fs/promises"

import { tmpdir } from "node:os"
import { userHomeDir } from "../../../src/memory/core/identity/home-directory"
import { posix } from "node:path"

import * as memoryFs from "../../../src/memory/core/fs/resilient"

export const AUTOMOUNT_TRIGGER_CASES = [
  "/home",
  "/home/qa-other/work/SKILL.md",
  "/net/host/share/note.md",
  "/HOME/qa-other/work/note.md",
  "/System/Volumes/Data/home/qa-other/work/note.md",
] as const

const isTrigger = (path: unknown): boolean => {
  const text = typeof path === "string" ? path : path instanceof URL ? path.pathname : ""
  if (!text.startsWith("/")) return false
  const under = (path: string, root: string) => path === root || path.startsWith(`${root}/`)
  const lexical = posix.resolve(text).toLowerCase()
  const home = posix.resolve(userHomeDir()).toLowerCase()
  const roots = ["/home", "/net", "/system/volumes/data/home", "/system/volumes/data/net"]
  // 테스트용 임시 경로는 가로채지 않는다. TMPDIR이 트리거 자체 또는 `/`이면 이 예외를 적용하지 않는다(#11547).
  const tmp = posix.resolve(tmpdir()).toLowerCase()
  const fixture = tmp !== "/" && !roots.includes(tmp) && under(lexical, tmp)
  return roots.some((root) => under(lexical, root)) && (home === "/" || !under(lexical, home)) && !fixture
}

type Restorable = { mockRestore(): void }

/** darwin으로 실행하면서 자동 마운트 경로를 푸는 파일 시스템 호출을 기록하고 거부한다. */
export async function withAutomountTrap(body: () => unknown): Promise<string[]> {
  const touched: string[] = []
  const trap = (name: string, path: unknown): void => {
    if (!isTrigger(path)) return
    touched.push(`${name}(${String(path)})`)
    throw Object.assign(new Error(`AUTOMOUNT_TRAP ${name} ${String(path)}`), { code: "EAUTOMOUNT_TRAP" })
  }
  const spies: Restorable[] = []
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  const wrapSync = (module: Record<string, unknown>, name: string, label: string): void => {
    const original = module[name]
    if (typeof original !== "function") return
    const native = (original as { native?: (...args: unknown[]) => unknown }).native
    const spy = spyOn(module as Record<string, (...args: unknown[]) => unknown>, name).mockImplementation(
      (path: unknown, ...rest: unknown[]) => {
        trap(`${label}.${name}`, path)
        return (original as (...args: unknown[]) => unknown)(path, ...rest)
      },
    )
    if (native !== undefined) {
      Object.assign(spy, {
        native: (path: unknown, ...rest: unknown[]) => {
          trap(`${label}.${name}.native`, path)
          return native(path, ...rest)
        },
      })
    }
    spies.push(spy)
  }
  try {
    for (const [module, label] of [
      [nodeFs, "fs"],
      [memoryFs, "memoryFs"],
    ] as const) {
      for (const name of ["realpathSync", "lstatSync", "statSync", "existsSync", "readFileSync", "realpath"])
        wrapSync(module as unknown as Record<string, unknown>, name, label)
    }
    for (const name of ["realpath", "lstat", "stat"])
      wrapSync(nodeFsPromises as unknown as Record<string, unknown>, name, "fsp")
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true })
    await body()
  } finally {
    if (platform !== undefined) Object.defineProperty(process, "platform", platform)
    for (const spy of spies.reverse()) spy.mockRestore()
  }
  return touched
}
