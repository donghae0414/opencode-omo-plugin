// senpi omo-senpi `components/memory/sandbox-paths.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 파일 시스템과 macOS 자동 마운트 확인 함수를 쓴다.

import { accessSync, constants, existsSync, realpathSync } from "./core/fs/resilient"
import { isDarwinAutomountTriggerPath } from "./read-path"
import { basename, delimiter, dirname, isAbsolute, join } from "node:path"

/**
 * 존재하는 앞부분만 실제 경로로 풀고 나머지 경로를 붙인다.
 * 아직 없는 런타임 디렉터리에도 지정한 전체 경로만 권한을 주고 부모까지 넓히지 않는다.
 */
export function canonicalPath(path: string): string {
  // macOS 자동 마운트 경로는 그대로 허용한다. 경로를 풀면 호스트 스레드가 멈출 수 있다(#11545).
  if (isDarwinAutomountTriggerPath(path)) return path
  const segments: string[] = []
  let current = path
  for (;;) {
    if (existsSync(current)) return join(realpathSync(current), ...segments.reverse())
    const parent = dirname(current)
    if (parent === current) return path
    segments.push(basename(current))
    current = parent
  }
}

export function canonicalAbsentPath(path: string): string {
  return join(canonicalPath(dirname(path)), basename(path))
}

export function defaultWhich(command: string): string | undefined {
  const found = firstExecutableOnPath(command, process.env.PATH)
  if (found !== undefined) return found
  if (command === "sandbox-exec" && existsSync("/usr/bin/sandbox-exec")) return "/usr/bin/sandbox-exec"
  return undefined
}

export function resolveInnerCommand(command: string, env: NodeJS.ProcessEnv): string | undefined {
  if (isAbsolute(command)) return command
  return firstExecutableOnPath(command, env.PATH)
}

function firstExecutableOnPath(command: string, path: string | undefined): string | undefined {
  for (const entry of (path ?? "").split(delimiter)) {
    if (entry === "") continue
    const candidate = join(entry, command)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch {
      // 이 경로의 파일은 실행할 수 없다. PATH의 다음 항목을 검사한다.
    }
  }
  return undefined
}
