// senpi omo-senpi `components/memory/sandbox-platform.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 파일 시스템과 홈 디렉터리 함수를 쓴다.
// - 이식한 사용자 네임스페이스 확인 모듈을 쓴다.
// allow: SIZE_OK — 원본과 같은 단위로 유지해서 이식 차이를 확인한다.

import { existsSync, lstatSync, mkdirSync, realpathSync } from "./core/fs/resilient"
import { userHomeDir } from "./core/identity/home-directory"
import { dirname, join } from "node:path"

import { attestUsernsRoots, inheritedTrustPaths, USERNS_ROOTS_ENV } from "./sandbox-trust-userns"

import type { ReflectionSpawnArgs } from "./worker/spawn"

/** reflection의 명령, 인수, 환경 변수만 바꾼다. */
type SandboxableSpawnArgs = ReflectionSpawnArgs

type SandboxSurface = "reflection"
import { canonicalAbsentPath, canonicalPath, defaultWhich, resolveInnerCommand } from "./sandbox-paths"
import { probeBwrapUsability, type SandboxUsability } from "./sandbox-bwrap-probe"
import { SandboxUnavailableError, type SandboxPolicy } from "./sandbox-contracts"

export { classifyBwrapSmoke, probeBwrapUsability, type SandboxUsability } from "./sandbox-bwrap-probe"

export interface PathSandboxInput {
  readonly surface: SandboxSurface
  readonly policy: SandboxPolicy
  readonly writableDirs: readonly string[]
  /**
   * 아직 없는 경로에 파일과 디렉터리 쓰기를 모두 허용한다.
   * proper-lockfile은 잠금 디렉터리를 만든 다음 그 안에 쓴다. 부모 경로만 정규화한다.
   */
  readonly lockPaths?: readonly string[]
  readonly payloadPaths: readonly string[]
  readonly fallbackDir: string
  readonly foreignRoots?: readonly string[]
  readonly command: string
  readonly env: NodeJS.ProcessEnv
  readonly errorRethrow?: (error: SandboxUnavailableError) => never
  readonly platform?: NodeJS.Platform
  readonly which?: (command: string) => string | undefined
  /**
   * Linux 실행 파일이 실제로 샌드박스를 시작할 수 있는지 확인한다.
   * 기본 검사는 파일이 있을 때만 실행한다. 테스트의 가상 경로로는 실행하지 않는다.
   */
  readonly probe?: (executable: string) => SandboxUsability | Promise<SandboxUsability>
}

export interface GenericSandboxTransform<T> {
  (spawnArgs: T): T | Promise<T>
  readonly wasSandboxed: boolean
  readonly warning?: string
}

export function buildPathSandboxTransform<T extends SandboxableSpawnArgs>(
  input: PathSandboxInput,
): GenericSandboxTransform<T> {
  if (input.policy === "off") return identityTransform()

  const platform = input.platform ?? process.platform
  const executable = resolveExecutable(platform, input.which ?? defaultWhich)
  if (executable === undefined) {
    const reason =
      platform === "darwin"
        ? "sandbox-exec not found"
        : platform === "linux"
          ? "bwrap not found"
          : "platform is unsupported"
    if (input.policy === "required") {
      const error = new SandboxUnavailableError(platform, reason)
      if (input.errorRethrow !== undefined) input.errorRethrow(error)
      throw error
    }
    return identityTransform(
      `${input.surface} sandbox unavailable on ${platform}: ${reason}; running unsandboxed because policy is auto`,
    )
  }

  // 동기 검사는 변환을 만들 때 처리한다. 비동기 검사는 실행 시까지 기다려 이벤트 루프를 막지 않는다.
  let linuxProbeError: SandboxUnavailableError | undefined
  let linuxProbeWarning: string | undefined
  let deferAsyncProbe = false

  const lockPaths = input.lockPaths ?? []
  if (platform !== "darwin" && lockPaths.length > 0) {
    const reason = `${platform} sandbox cannot grant the agent lockfile paths (${lockPaths.join(", ")}); bwrap has no minimal grant for entries that do not exist yet`
    if (input.policy === "required") {
      const error = new SandboxUnavailableError(platform, reason)
      if (input.errorRethrow !== undefined) input.errorRethrow(error)
      throw error
    }
    return identityTransform(
      `${input.surface} sandbox unavailable on ${platform}: ${reason}; running unsandboxed because policy is auto`,
    )
  }

  const writableDirs = input.writableDirs.map(canonicalPath)
  if (platform === "darwin") {
    const payloads = input.payloadPaths.map(canonicalPath)
    const foreignRoots = (input.foreignRoots ?? []).map(canonicalPath)
    const lockPathsResolution = resolveLockPaths({
      lockPaths,
      surface: input.surface,
      policy: input.policy,
      platform,
      errorRethrow: input.errorRethrow,
    })
    if ("warning" in lockPathsResolution) return identityTransform(lockPathsResolution.warning)
    const tempDir = join(dirname(payloads[0] ?? canonicalPath(input.fallbackDir)), ".sandbox-tmp")
    mkdirSync(tempDir, { recursive: true, mode: 0o700 })
    const profile = buildDarwinProfile({
      writableDirs,
      lockPaths: lockPathsResolution.paths,
      tempDir,
      payloads,
      foreignRoots,
    })
    return guardedSandboxedTransform(input.surface, input.command, input.env, (spawnArgs, innerCommand) => ({
      ...spawnArgs,
      command: executable,
      args: ["-p", profile, "--", innerCommand, ...spawnArgs.args],
      env: { ...spawnArgs.env, TMPDIR: tempDir },
    }))
  }

  // Linux 동기 검사는 지금 처리하고 비동기 검사는 실행할 때 처리한다.
  if (platform === "linux") {
    const probeResult = (input.probe ?? defaultProbe)(executable)
    if (probeResult instanceof Promise) {
      // 실행 시 비동기 검사 결과를 처리한다.
      deferAsyncProbe = true
    } else {
      // 동기 검사가 실패하면 바로 처리한다.
      if (!probeResult.usable) {
        const reason = `bwrap cannot create a sandbox: ${probeResult.reason}`
        if (input.policy === "required") {
          linuxProbeError = new SandboxUnavailableError(platform, reason)
          if (input.errorRethrow !== undefined) input.errorRethrow(linuxProbeError)
          throw linuxProbeError
        }
        linuxProbeWarning = `${input.surface} sandbox unavailable on ${platform}: ${reason}; running unsandboxed because policy is auto`
      }
    }
  }

  // Linux 명령 변환에서 bwrap 검사 결과를 처리한다.
  const innerCommand = resolveInnerCommand(input.command, input.env)
  if (innerCommand === undefined) {
    return identityTransform(
      `${input.surface} sandbox unavailable: inner command "${input.command}" is not absolute and could not be resolved; running unsandboxed`,
    )
  }

  const buildTransform = (spawnArgs: T): T => {
    // bwrap은 바인드 원본이 없으면 실패한다. 실제로 바인드할 때만 지정한 디렉터리를 0700으로 만든다.
    for (const writableDir of writableDirs) createPlannedDirNoFollow(writableDir, input.surface)
    // 자식은 전용 tmpfs를 임시 디렉터리로 쓴다.
    // 사용자 네임스페이스에서 root 소유권을 직접 볼 수 없어서 inode로 확인할 경로를 전달한다(senpi#5334).
    return {
      ...spawnArgs,
      env: {
        ...spawnArgs.env,
        TMPDIR: "/tmp",
        [USERNS_ROOTS_ENV]: attestUsernsRoots([
          join(spawnArgs.env.HOME ?? userHomeDir(), ".omo", "engine-trust"),
          ...inheritedTrustPaths(spawnArgs.env.SENPI_ENGINE_TRUST),
        ]),
      },
      command: executable,
      args: [
        "--ro-bind",
        "/",
        "/",
        "--dev-bind",
        "/dev",
        "/dev",
        "--tmpfs",
        "/tmp",
        ...writableDirs.flatMap((writableDir) => ["--bind", writableDir, writableDir]),
        "--chdir",
        spawnArgs.cwd,
        "--",
        innerCommand,
        ...spawnArgs.args,
      ],
    }
  }

  // 지연한 검사의 경고는 가장 최근 실행 결과를 나타낸다.
  let spawnWarning = linuxProbeWarning
  const applyUsability = (spawnArgs: T, usability: SandboxUsability): T => {
    if (usability.usable) {
      spawnWarning = undefined
      return buildTransform(spawnArgs)
    }
    const reason = `bwrap cannot create a sandbox: ${usability.reason}`
    if (input.policy === "required") {
      const error = new SandboxUnavailableError(platform, reason)
      if (input.errorRethrow !== undefined) input.errorRethrow(error)
      throw error
    }
    spawnWarning = `${input.surface} sandbox unavailable on ${platform}: ${reason}; running unsandboxed because policy is auto`
    return spawnArgs
  }

  const linuxTransform = (spawnArgs: T): T | Promise<T> => {
    // 준비 중에 검사 오류가 발생하면 다시 던진다.
    if (linuxProbeError !== undefined) {
      throw linuxProbeError
    }
    // 준비 중에 경고가 발생하면 인수를 바꾸지 않는다.
    if (linuxProbeWarning !== undefined) {
      return spawnArgs
    }
    // 비동기 검사의 결과를 확인한다.
    if (deferAsyncProbe) {
      const probeResult = (input.probe ?? defaultProbe)(executable)
      if (probeResult instanceof Promise) {
        return probeResult.then((usability) => applyUsability(spawnArgs, usability))
      }
      return applyUsability(spawnArgs, probeResult)
    }
    // 동기 검사가 성공했다.
    return buildTransform(spawnArgs)
  }

  return Object.defineProperties(linuxTransform, {
    wasSandboxed: { enumerable: true, get: () => spawnWarning === undefined },
    warning: { enumerable: true, get: () => spawnWarning },
  }) as GenericSandboxTransform<T>
}

function buildDarwinProfile(input: {
  readonly writableDirs: readonly string[]
  readonly lockPaths: readonly string[]
  readonly tempDir: string
  readonly payloads: readonly string[]
  readonly foreignRoots: readonly string[]
}): string {
  const writable = [...input.writableDirs, input.tempDir]
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    ...writable.map((path) => `(allow file-write* (subpath ${seatbeltString(path)}))`),
    ...input.lockPaths.map(
      (path) => `(allow file-write* (literal ${seatbeltString(path)}) (subpath ${seatbeltString(path)}))`,
    ),
    '(allow file-write* (literal "/dev/null"))',
    '(allow file-write* (literal "/dev/tty"))',
    ...input.payloads.map((path) => `(allow file-read* (literal ${seatbeltString(path)}))`),
    ...input.foreignRoots.map((path) => `(deny file-read* (subpath ${seatbeltString(path)}))`),
  ].join("\n")
}

function resolveExecutable(
  platform: NodeJS.Platform,
  which: (command: string) => string | undefined,
): string | undefined {
  if (platform === "darwin") return which("sandbox-exec")
  if (platform === "linux") return which("bwrap")
  return undefined
}

/**
 * 파일이 있을 때만 검사 프로세스를 실행한다. 테스트가 준 가상 경로는 동기 성공으로 처리한다.
 */
function defaultProbe(executable: string): SandboxUsability | Promise<SandboxUsability> {
  if (!existsSync(executable)) return { usable: true }
  return probeBwrapUsability(executable)
}

type LockPathsResolution = { readonly paths: readonly string[] } | { readonly warning: string }

/**
 * 잠금 경로는 부모가 있을 때만 정규화한다. 부모가 없으면 잠금을 만들 수 없으므로 권한을 주지 않는다.
 */
function resolveLockPaths(input: {
  readonly lockPaths: readonly string[]
  readonly surface: SandboxSurface
  readonly policy: SandboxPolicy
  readonly platform: NodeJS.Platform
  readonly errorRethrow?: (error: SandboxUnavailableError) => never
}): LockPathsResolution {
  const paths: string[] = []
  const absentParents: string[] = []
  for (const lockPath of input.lockPaths) {
    const parent = dirname(lockPath)
    if (existsSync(parent)) paths.push(canonicalAbsentPath(lockPath))
    else if (!absentParents.includes(parent)) absentParents.push(parent)
  }
  if (absentParents.length === 0) return { paths }
  const reason = `lock parent directories do not exist (${absentParents.join(", ")})`
  if (input.policy === "required") {
    const error = new SandboxUnavailableError(input.platform, reason)
    if (input.errorRethrow !== undefined) input.errorRethrow(error)
    throw error
  }
  return {
    warning: `${input.surface} sandbox unavailable on ${input.platform}: ${reason}; running unsandboxed because policy is auto`,
  }
}

function seatbeltString(path: string): string {
  return JSON.stringify(path)
}

function identityTransform<T>(warning?: string): GenericSandboxTransform<T> {
  return Object.assign((spawnArgs: T) => spawnArgs, {
    wasSandboxed: false,
    ...(warning === undefined ? {} : { warning }),
  })
}

function guardedSandboxedTransform<T extends SandboxableSpawnArgs>(
  surface: SandboxSurface,
  command: string,
  env: NodeJS.ProcessEnv,
  transform: (spawnArgs: T, innerCommand: string) => T,
): GenericSandboxTransform<T> {
  const innerCommand = resolveInnerCommand(command, env)
  if (innerCommand === undefined) {
    return identityTransform(
      `${surface} sandbox unavailable: inner command "${command}" is not absolute and could not be resolved; running unsandboxed`,
    )
  }
  return Object.assign((spawnArgs: T) => transform(spawnArgs, innerCommand), { wasSandboxed: true })
}

// 심볼릭 링크를 따라가지 않고 누락된 디렉터리를 한 단계씩 만든다.
// 기존 경로와 최종 경로가 준비할 때의 정규 경로와 같은지 확인한다.
function createPlannedDirNoFollow(dir: string, surface: string): void {
  const refuse = (resolved: string): never => {
    throw new Error(
      `${surface} sandbox refused to bind ${dir}: it now resolves to ${resolved} (a symlink appeared on the path after the sandbox was planned); remove the link and run again`,
    )
  }
  const missing: string[] = []
  let cursor = dir
  while (!lexists(cursor)) {
    missing.unshift(cursor)
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  if (lexists(cursor) && realpathSync(cursor) !== cursor) refuse(realpathSync(cursor))
  // 각 단계의 lstat와 mkdir은 별도 호출이다. 그 사이에 경로를 바꿀 수 있다(#10329).
  // Node는 mkdirat 또는 O_NOFOLLOW로 이 디렉터리 순회를 할 수 없다.
  // 이 경합에 링크를 설치하려면 해당 사용자의 0700 런타임 경로에 쓰기 권한이 필요하다.
  for (const segment of missing) {
    try {
      mkdirSync(segment, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    if (lstatSync(segment).isSymbolicLink()) refuse(realpathSync(segment))
  }
  const resolved = realpathSync(dir)
  if (resolved !== dir) refuse(resolved)
}

function lexists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
    throw error
  }
}
