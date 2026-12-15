// senpi omo-senpi `components/memory/sandbox.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 쓰지 않는 가져오기를 제거했다.

import type { SandboxPolicy, SandboxTransform, SandboxUnavailableError } from "./sandbox-contracts"
import { buildPathSandboxTransform, type SandboxUsability } from "./sandbox-platform"

export { SandboxUnavailableError, type SandboxPolicy, type SandboxTransform } from "./sandbox-contracts"
export type { SandboxUsability } from "./sandbox-platform"

export function buildSandboxTransform(input: {
  readonly policy: SandboxPolicy
  readonly worktreeDir: string
  readonly gitCommonDir: string
  readonly payloadPaths: readonly string[]
  readonly runtimeWrites?: readonly string[]
  readonly foreignRoots?: readonly string[]
  readonly command: string
  readonly env: NodeJS.ProcessEnv
  readonly errorRethrow?: (error: SandboxUnavailableError) => never
  readonly platform?: NodeJS.Platform
  readonly which?: (command: string) => string | undefined
  readonly probe?: (executable: string) => SandboxUsability
}): SandboxTransform {
  // identity-runtime이 에이전트 디렉터리 전체에 쓰기를 허용한다. 잠금 파일에 별도 권한이 필요하지 않다.
  // 여기서 홈을 다시 찾으면 아직 없는 홈 때문에 샌드박스를 쓰지 않을 수 있다.
  return buildPathSandboxTransform({
    surface: "reflection",
    policy: input.policy,
    writableDirs: [input.worktreeDir, input.gitCommonDir, ...(input.runtimeWrites ?? [])],
    payloadPaths: input.payloadPaths,
    fallbackDir: input.worktreeDir,
    foreignRoots: input.foreignRoots,
    command: input.command,
    env: input.env,
    errorRethrow: input.errorRethrow,
    platform: input.platform,
    which: input.which,
    probe: input.probe,
  })
}
