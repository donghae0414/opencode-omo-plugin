// senpi omo-senpi `components/memory/sandbox-contracts.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 동작을 바꾸지 않았다.

import type { ReflectionSpawnArgs } from "./worker/spawn"

export type SandboxPolicy = "required" | "auto" | "off"

export interface SandboxTransform {
  (spawnArgs: ReflectionSpawnArgs): ReflectionSpawnArgs | Promise<ReflectionSpawnArgs>
  readonly wasSandboxed: boolean
  readonly warning?: string
}

export class SandboxUnavailableError extends Error {
  readonly platform: NodeJS.Platform

  constructor(platform: NodeJS.Platform, reason: string) {
    super(`required reflection sandbox unavailable on ${platform}: ${reason}`)
    this.name = "SandboxUnavailableError"
    this.platform = platform
  }
}
