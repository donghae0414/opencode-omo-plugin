import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"

export class AstGrepBinaryError extends Error {
  override readonly name = "AstGrepBinaryError"
}

type CliResolver = { readonly resolveBinaryPath: () => string | null }

const VERSION_PROBE_TIMEOUT_MS = 5_000
let resolved: string | undefined

function locateNativeBinary(): string | null {
  // @ast-grep/cli는 네이티브 바이너리를 플랫폼별 선택 의존성으로 배포한다. 이 탐색기가 그 바이너리를 찾는다.
  // 이 패키지의 postinstall 단계는 바이너리를 패키지의 `ast-grep` shim 위에 복사한다. 그러나 설치 스크립트를 막는
  // 패키지 관리자는 이 단계를 건너뛴다. 그래서 플러그인은 shim을 실행하지 않고 탐색기에 네이티브 경로를 요청한다.
  const require = createRequire(import.meta.url)
  try {
    return (require("@ast-grep/cli/postinstall.js") as CliResolver).resolveBinaryPath()
  } catch {
    return null
  }
}

/**
 * @ast-grep/cli 의존성의 ast-grep 바이너리 절대 경로. PATH에서 `sg`를 찾지 않는다. Linux에서 그 이름은
 * 보통 shadow-utils 명령이다.
 */
export function resolveAstGrepBinary(): string {
  if (resolved) return resolved
  const path = locateNativeBinary()
  if (!path) {
    throw new AstGrepBinaryError(
      `ast-grep binary not found: the @ast-grep/cli dependency has no native binary for ${process.platform}-${process.arch}. ` +
        "Reinstall opencode-omo-plugin with optional dependencies enabled.",
    )
  }
  let version: string
  try {
    version = execFileSync(path, ["--version"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: VERSION_PROBE_TIMEOUT_MS, windowsHide: true,
    })
  } catch (error) {
    throw new AstGrepBinaryError(`ast-grep binary at ${path} could not run: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!version.toLowerCase().includes("ast-grep")) {
    throw new AstGrepBinaryError(`ast-grep binary at ${path} did not report an ast-grep version`)
  }
  resolved = path
  return path
}
