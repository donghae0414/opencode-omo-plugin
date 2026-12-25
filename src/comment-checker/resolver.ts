// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일은 이 패키지의 MIT 파일과 다르게 Sustainable Use License 1.0을 따른다.
// LICENSES/SUL-1.0.md를 본다. Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent 커밋 3979885dd1의 packages/omo-senpi/src/components/comment-checker/resolver.ts와
// omo-senpi utils.ts(isMissingModuleValue).
// 수정: `PATH`와 omo 공유 캐시(버전 마커 포함)에서는 찾지 않는다. 환경 변수와 의존성 패키지에서만 찾는다.
// 주석을 한국어로 옮겼다.

import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { isAbsolute } from "node:path"

export const COMMENT_CHECKER_ENV_KEY = "OMO_COMMENT_CHECKER_BIN"
const COMMENT_CHECKER_PACKAGE_NAME = "@code-yeongyu/comment-checker"

export interface ResolverOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly existsSync?: (path: string) => boolean
  readonly requireModule?: (moduleName: string) => unknown
}

/**
 * comment-checker 바이너리의 절대 경로. 두 곳에서만 찾는다: `OMO_COMMENT_CHECKER_BIN`(있는 파일의 절대 경로),
 * 그 다음 `@code-yeongyu/comment-checker` 의존성의 플랫폼 패키지. 아무것도 없으면 `null`이다. 내려받지 않는다.
 * 패키지를 불러올 때 모듈 없음이 아닌 오류가 나면 그 오류를 던진다.
 */
export function resolveCommentCheckerBinary(options: ResolverOptions = {}): string | null {
  const exists = options.existsSync ?? existsSync
  const envPath = (options.env ?? process.env)[COMMENT_CHECKER_ENV_KEY]?.trim()
  if (envPath && isAbsolute(envPath) && exists(envPath)) return envPath
  return packageBinary(options.requireModule ?? createRequire(import.meta.url), exists)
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
    // 패키지나 플랫폼 패키지가 없으면 바이너리가 없다. 다른 오류는 호출자가 로그를 남기고 훅을 끈다.
    if (isMissingModule(error)) return null
    throw error
  }
}
