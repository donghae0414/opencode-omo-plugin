// senpi omo-senpi `components/memory/worker/senpi-command.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점(오너 결정 B3-Q1): reflection 자식은 `senpi -p` 대신 `opencode run`이다. 실행 파일을 찾는 규칙은 omo와 같은 순서이다.
// - omo는 compiled omo 실행 파일이면 자기 자신을 실행한다. 이 플러그인은 opencode 서버 안에서 실행되므로 `process.execPath`가
//   opencode 실행 파일이면 그것을 실행한다(PATH의 다른 opencode는 다른 설치일 수 있다).
// - 아니면 PATH의 `opencode`를 찾는다. 둘 다 없으면 omo처럼 실행할 수 없다는 오류를 던진다.
// - senpi 패키지 디렉터리 환경 변수(`*_PACKAGE_DIR`) 처리는 opencode에 없으므로 옮기지 않았다.
import { basename } from "node:path"

export type OpencodeLauncher = {
  readonly command: string
  readonly prefixArgs: readonly string[]
}

export type OpencodeLaunchRuntime = {
  readonly execPath: string
  readonly which: (command: string, path: string | undefined) => string | null
}

const OPENCODE_EXECUTABLE = /^opencode(?:\.exe)?$/i

export function resolveOpencodeLaunch(env: NodeJS.ProcessEnv, runtime: OpencodeLaunchRuntime = defaultRuntime()): OpencodeLauncher {
  if (OPENCODE_EXECUTABLE.test(basename(runtime.execPath))) return { command: runtime.execPath, prefixArgs: [] }
  const found = runtime.which("opencode", env.PATH)
  if (found !== null) return { command: found, prefixArgs: [] }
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

function defaultRuntime(): OpencodeLaunchRuntime {
  return {
    execPath: process.execPath,
    which: (command, path) => Bun.which(command, path === undefined ? {} : { PATH: path }),
  }
}
