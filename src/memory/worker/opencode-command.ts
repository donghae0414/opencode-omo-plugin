// senpi omo-senpi `components/memory/worker/senpi-command.ts:31-51`과 senpi-task `runners/rpc/senpi-launcher.ts`
// (`resolveSenpiLaunchTarget`, `normalizeSenpiLauncher`, `declaredSenpiCli`)(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점(오너 결정 B3-Q1): reflection 자식은 `senpi -p` 대신 `opencode run`이다. 실행 파일을 찾는 순서는 omo와 같다.
// 1. omo는 compiled omo 실행 파일이면 자기 자신을 실행한다. 이 플러그인은 opencode 서버 안에서 실행되므로 `process.execPath`가
//    opencode 실행 파일이면 그것을 실행한다(PATH의 다른 opencode는 다른 설치일 수 있다).
// 2. PATH의 `opencode`이다. win32에서 `.exe`가 아니면 npm shim(`opencode.cmd`)이다. Node는 shell 없이 `.cmd`를 실행하지 못하므로
//    shim이 가리키는 패키지(`@opencode/cli`)가 선언한 bin을 실행한다. 그 bin이 JS 파일이면 omo처럼 interpreter 앞 인자를 둔다.
//    `@opencode/cli` 2.5.1의 bin은 native 실행 파일 `bin/opencode.exe`이다(실측, Linux에서도 같은 이름).
// 3. win32에서 PATH의 `opencode.cmd`, `opencode` shim을 다시 찾는다.
// 4. 이 플러그인이 찾을 수 있는 설치된 `@opencode/cli` 패키지의 bin이다.
// 5. 실행 중인 entry script(`process.argv[1]`)를 실행 중인 interpreter로 실행한다.
// 모두 없으면 omo처럼 실행할 수 없다는 오류를 던진다. senpi 패키지 디렉터리 환경 변수(`*_PACKAGE_DIR`) 처리는 opencode에 없으므로
// 옮기지 않았다. omo `resolveSenpiExecutable`의 PATH 후보 realpath 정규화, 엔진 버전 동일 검사(`passesEngineParity`), `SENPI_BIN`
// 덮어쓰기 환경 변수도 opencode에 대응이 없어서 옮기지 않았다. Windows 분기는 이 PC에서 측정하지 못했다(fixture 테스트만 있다).
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, isAbsolute, join } from "node:path"

export type OpencodeLauncher = {
  readonly command: string
  readonly prefixArgs: readonly string[]
}

export type OpencodeLaunchRuntime = {
  readonly execPath: string
  readonly platform: NodeJS.Platform
  readonly argv: readonly string[]
  readonly which: (command: string, path: string | undefined) => string | null
  readonly resolveInstalledCli: () => string | null
}

const OPENCODE_EXECUTABLE = /^opencode(?:\.exe)?$/i
const OPENCODE_PACKAGE_DIR = join("@opencode", "cli")
const SCRIPT_ENTRY = /\.(?:[cm]?js|[cm]?ts)$/i

export function resolveOpencodeLaunch(env: NodeJS.ProcessEnv, runtime: OpencodeLaunchRuntime = defaultRuntime()): OpencodeLauncher {
  if (OPENCODE_EXECUTABLE.test(basename(runtime.execPath))) return { command: runtime.execPath, prefixArgs: [] }
  const found = runtime.which("opencode", env.PATH)
  const normalized = found === null ? null : normalizeOpencodeLauncher(found, runtime)
  if (normalized !== null) return normalized
  if (runtime.platform === "win32") {
    for (const name of ["opencode.cmd", "opencode"]) {
      const shim = runtime.which(name, env.PATH)
      const launcher = shim === null ? null : normalizeOpencodeLauncher(shim, runtime)
      if (launcher !== null) return launcher
    }
  }
  const installedCli = runtime.resolveInstalledCli()
  if (installedCli !== null) return cliLauncher(installedCli, runtime)
  const entry = runtime.argv[1]
  if (entry !== undefined && isAbsolute(entry) && existsSync(entry)) return { command: runtime.execPath, prefixArgs: [entry] }
  throw new Error("Unable to resolve a runnable opencode launcher")
}

/** 호스트가 준 실행 명령이 있으면 그것을 쓴다(테스트와 다른 설치). 명령과 앞 인자를 함께 지킨다. */
export function resolveMemoryChildLaunch(input: {
  readonly opencodeCommand?: string
  readonly opencodePrefixArgs?: readonly string[]
  readonly env: NodeJS.ProcessEnv
}): OpencodeLauncher {
  if (input.opencodeCommand === undefined) return resolveOpencodeLaunch(input.env)
  return { command: input.opencodeCommand, prefixArgs: input.opencodePrefixArgs ?? [] }
}

/** omo `normalizeSenpiLauncher`이다. win32의 `.exe`가 아닌 PATH 결과는 npm shim이므로 그 패키지가 선언한 bin을 실행한다. */
function normalizeOpencodeLauncher(executable: string, runtime: OpencodeLaunchRuntime): OpencodeLauncher | null {
  if (runtime.platform !== "win32" || executable.toLowerCase().endsWith(".exe")) return { command: executable, prefixArgs: [] }
  const shimDir = dirname(executable)
  const packageRoot = [join(shimDir, "node_modules", OPENCODE_PACKAGE_DIR), join(shimDir, "..", OPENCODE_PACKAGE_DIR)].find(
    (candidate) => existsSync(join(candidate, "package.json")),
  )
  return packageRoot === undefined ? null : cliLauncher(declaredOpencodeCli(packageRoot), runtime)
}

function cliLauncher(cli: string, runtime: OpencodeLaunchRuntime): OpencodeLauncher {
  return SCRIPT_ENTRY.test(cli) ? { command: runtime.execPath, prefixArgs: [cli] } : { command: cli, prefixArgs: [] }
}

/** omo `declaredSenpiCli`이다. 패키지가 선언한 `opencode` bin이다. 선언한 파일이 없으면 다른 엔진을 실행하지 않고 오류이다. */
export function declaredOpencodeCli(packageRoot: string): string {
  const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { bin?: unknown }
  const bin = manifest.bin
  const relative =
    typeof bin === "string" ? bin : isRecord(bin) && typeof bin.opencode === "string" ? bin.opencode : undefined
  if (relative === undefined) throw new Error(`opencode package at ${packageRoot} declares no opencode bin`)
  const cliPath = join(packageRoot, relative)
  if (!existsSync(cliPath)) throw new Error(`opencode package at ${packageRoot} declares ${cliPath}, which is missing`)
  return cliPath
}

function resolveInstalledOpencodeCli(): string | null {
  const require = createRequire(import.meta.url)
  for (const modulesDir of require.resolve.paths(join(OPENCODE_PACKAGE_DIR, "package.json")) ?? []) {
    const packageRoot = join(modulesDir, OPENCODE_PACKAGE_DIR)
    if (existsSync(join(packageRoot, "package.json"))) return declaredOpencodeCli(packageRoot)
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function defaultRuntime(): OpencodeLaunchRuntime {
  return {
    execPath: process.execPath,
    platform: process.platform,
    argv: process.argv,
    which: (command, path) => Bun.which(command, path === undefined ? {} : { PATH: path }),
    resolveInstalledCli: resolveInstalledOpencodeCli,
  }
}
