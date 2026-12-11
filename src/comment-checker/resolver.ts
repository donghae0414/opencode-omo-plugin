// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 3979885dd1의 packages/omo-senpi/src/components/comment-checker/resolver.ts와
// packages/comment-checker-core/src/release.ts(commentCheckerBinaryName, commentCheckerCacheDir), cached-release.ts
// (isCachedCommentCheckerCurrent), omo-senpi utils.ts(isMissingModuleValue).
// 수정: omo 에이전트 디렉터리 캐시(agentDirOnly)는 뺐다.
// 주석을 한국어로 옮겼다.

import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"

export const COMMENT_CHECKER_ENV_KEY = "OMO_COMMENT_CHECKER_BIN"
const COMMENT_CHECKER_PACKAGE_NAME = "@code-yeongyu/comment-checker"
// omo(OpenCode 판, senpi 판)가 받은 바이너리를 두는 공유 캐시 디렉터리의 이름이다.
const COMMENT_CHECKER_CACHE_DIR_NAME = "oh-my-opencode"
// omo 다운로더가 캐시에 바이너리와 함께 쓰는 파일이다. 내용은 omo가 고정한 릴리스 버전이다.
export const COMMENT_CHECKER_VERSION_MARKER = "comment-checker.version"
export const COMMENT_CHECKER_CACHE_RELEASE_VERSION = "0.8.0"

export interface ResolverOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly existsSync?: (path: string) => boolean
  readonly readFile?: (path: string) => string
  readonly requireModule?: (moduleName: string) => unknown
  readonly pathLookup?: (binaryName: string) => string | null
  readonly platform?: NodeJS.Platform
  readonly homedir?: string
}

function binaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "comment-checker.exe" : "comment-checker"
}

/** Windows는 `%LOCALAPPDATA%\oh-my-opencode\bin`, 다른 OS는 `$XDG_CACHE_HOME/oh-my-opencode/bin`(기본 `~/.cache`). */
function commentCheckerCacheDir(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  home: string,
): string {
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || env.APPDATA || join(home, "AppData", "Local")
    return join(base, COMMENT_CHECKER_CACHE_DIR_NAME, "bin")
  }
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), COMMENT_CHECKER_CACHE_DIR_NAME, "bin")
}

/**
 * comment-checker 바이너리의 절대 경로. omo와 같은 순서로 찾는다: `OMO_COMMENT_CHECKER_BIN`(절대 경로),
 * `@code-yeongyu/comment-checker` 패키지, `PATH`, omo 공유 캐시. 아무것도 없으면 `null`이다. 내려받지 않는다.
 * 캐시는 버전 마커가 omo의 고정 버전일 때만 쓴다. 패키지를 불러올 때 모듈 없음이 아닌 오류가 나면 그 오류를 던진다.
 */
export function resolveCommentCheckerBinary(options: ResolverOptions = {}): string | null {
  const exists = options.existsSync ?? existsSync
  const env = options.env ?? process.env
  const envPath = env[COMMENT_CHECKER_ENV_KEY]?.trim()
  if (envPath && isAbsolute(envPath) && exists(envPath)) return envPath

  const fromPackage = packageBinary(options.requireModule ?? createRequire(import.meta.url), exists)
  if (fromPackage !== null) return fromPackage

  const platform = options.platform ?? process.platform
  const name = binaryName(platform)
  const fromPath = (options.pathLookup ?? findExecutableOnPath)(name)
  if (fromPath) return fromPath

  const cacheDir = commentCheckerCacheDir(platform, env, options.homedir ?? homedir())
  const cached = join(cacheDir, name)
  // 마커가 없거나 다른 버전이면 예전 omo가 남긴 바이너리이다. 쓰지 않는다(omo #8850).
  return exists(cached) && isCachedCurrent(cacheDir, options.readFile ?? ((path) => readFileSync(path, "utf8"))) ? cached : null
}

function isCachedCurrent(cacheDir: string, readFile: (path: string) => string): boolean {
  try {
    return readFile(join(cacheDir, COMMENT_CHECKER_VERSION_MARKER)).trim() === COMMENT_CHECKER_CACHE_RELEASE_VERSION
  } catch { // no-excuse-ok: catch -- 읽을 수 없는 마커는 없는 마커와 같다.
    return false
  }
}

// omo와 같다. 예전 Bun 런타임은 Error가 아닌 ResolveMessage 객체를 던진다.
function isMissingModule(error: unknown): boolean {
  if (error instanceof Error) return true
  return typeof error === "object" && error !== null &&
    (Reflect.get(error, "code") === "MODULE_NOT_FOUND" || Reflect.get(error, "name") === "ResolveMessage")
}

function packageBinary(requireModule: (moduleName: string) => unknown, exists: (path: string) => boolean): string | null {
  try {
    const exports = requireModule(COMMENT_CHECKER_PACKAGE_NAME)
    if (typeof exports !== "object" || exports === null) return null
    const getBinaryPath: unknown = Reflect.get(exports, "getBinaryPath")
    if (typeof getBinaryPath !== "function") return null
    const path: unknown = getBinaryPath()
    return typeof path === "string" && exists(path) ? path : null
  } catch (error) {
    // 패키지나 플랫폼 패키지가 없으면 다음 위치에서 찾는다. 다른 오류는 호출자가 로그를 남기고 훅을 끈다.
    if (isMissingModule(error)) return null
    throw error
  }
}

function findExecutableOnPath(name: string): string | null {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue
    const candidate = join(directory, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch { // no-excuse-ok: catch -- 이 디렉터리에는 실행 파일이 없다.
      continue
    }
  }
  return null
}
