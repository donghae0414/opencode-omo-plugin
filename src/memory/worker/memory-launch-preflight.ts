import type { ReflectionChildResult } from "./spawn"
import { runMemoryModelAttempts, type MemoryModelAttempt, type MemoryModelChain } from "./memory-model-attempts"
import { preflightMemoryModels } from "./model-preflight"
import { resolveOpencodeLaunch } from "./opencode-command"
import type { ReflectionModelCandidate } from "./resolve-model"
import type { RunAttempt } from "./run-artifacts"

export type MemoryLaunchSurface = "reflection" | "facts"

export type ResolveAndPreflightMemoryLaunchInput = {
  readonly candidates: MemoryModelChain
  readonly opencodeCommand?: string
  readonly opencodePrefixArgs?: readonly string[]
  readonly env: NodeJS.ProcessEnv
  readonly envFlag: "SENPI_MEMORY_REFLECTION" | "SENPI_MEMORY_FACTS"
  /** 자식에서 끌 다른 플러그인 id이다(senpi `--no-extensions`). */
  readonly otherPlugins: readonly string[]
  readonly configSources: readonly { readonly path: string; readonly exists: boolean }[]
  readonly warn?: (message: string, details?: unknown) => void
  readonly surfaceName: MemoryLaunchSurface
  readonly attempt: (
    candidate: ReflectionModelCandidate,
    attempt: number,
    nextAttempt: RunAttempt | undefined,
  ) => Promise<ReflectionChildResult>
}

export type ResolveAndPreflightMemoryLaunch = (
  input: ResolveAndPreflightMemoryLaunchInput,
) => Promise<MemoryModelAttempt>

export const resolveAndPreflightMemoryLaunch: ResolveAndPreflightMemoryLaunch = async (input) => {
  const launch =
    input.opencodeCommand === undefined
      ? resolveOpencodeLaunch(input.env)
      : { command: input.opencodeCommand, prefixArgs: input.opencodePrefixArgs ?? [] }
  const preflight = await preflightMemoryModels({
    candidates: input.candidates,
    launch,
    otherPlugins: input.otherPlugins,
    env: { ...input.env, [input.envFlag]: "1" },
    configSources: input.configSources,
    warn: input.warn,
  })
  return runMemoryModelAttempts(preflight.candidates, input.attempt)
}
