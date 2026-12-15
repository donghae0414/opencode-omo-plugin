import { dirname, join } from "node:path"

import type { OmoConfig } from "./config"
import type { MemoryIdentity } from "../core/identity/resolve"
import type { ReflectionWorktree } from "../core/reflection/worktree"
import type { ReservedRun } from "../core/reflection/machine"

import { prepareReflectionForkSpawn, prepareReflectionSpawn } from "./spawn"
import { MEMORY_PRESSURE_SOFT_RATIO } from "../projection.ts"
import type { ReflectionModelCandidate } from "./resolve-model"
import type { RunAttempt } from "./run-artifacts"

type ReflectionSpawnInput = {
  readonly fork?: { readonly parentSessionId: string; readonly parentCwd?: string }
  readonly run: ReservedRun
  readonly worktree: ReflectionWorktree
  readonly mergePolicy: "auto" | "integration"
  readonly category: string
  readonly candidate: ReflectionModelCandidate
  readonly attempt: number
  readonly hardDeadlineAt: number
  readonly memoryRoot?: string
  readonly nextAttempt?: RunAttempt
  readonly config: OmoConfig
  readonly identity: MemoryIdentity
  readonly env: NodeJS.ProcessEnv
  readonly otherPlugins: readonly string[]
  readonly opencodeCommand?: string
  readonly opencodePrefixArgs?: readonly string[]
}

export function prepareReflectionCandidateSpawn(input: ReflectionSpawnInput) {
  const builder = input.fork === undefined ? prepareReflectionSpawn : prepareReflectionForkSpawn
  const systemTokenBudget = input.config.memory.compileWarnTokens
  return builder({
    ...(input.fork === undefined
      ? {}
      : {
          parentSessionId: input.fork.parentSessionId,
          ...(input.fork.parentCwd === undefined ? {} : { parentCwd: input.fork.parentCwd }),
        }),
    run: input.run,
    worktree: input.worktree,
    reflectionSessionsDir: join(input.identity.paths.reflection, "runs"),
    category: input.category,
    model: input.candidate.model,
    thinking: input.candidate.thinking,
    ...(input.candidate.loadExtensions === true ? { loadExtensions: true } : {}),
    attempt: input.attempt,
    hardDeadlineAt: input.hardDeadlineAt,
    memoryRoot: input.memoryRoot ?? dirname(dirname(input.identity.paths.root)),
    maxConcurrentRuns: input.config.memory.reflection.max_concurrent_runs,
    nextAttempt: input.nextAttempt,
    env: input.env,
    otherPlugins: input.otherPlugins,
    mergePolicy: input.mergePolicy,
    skillsUsageSource: join(input.identity.paths.runtime, "skills-usage.json"),
    memoryUsageSource: join(input.identity.paths.runtime, "memory-usage.json"),
    dreamStateSource: join(input.identity.paths.runtime, "dream", "state.json"),
    peoplePolicy: {
      enabled: input.config.memory.agents[input.identity.id]?.people?.enabled ?? input.config.memory.people.enabled,
      max_entries: input.config.memory.agents[input.identity.id]?.people?.max_entries ?? input.config.memory.people.max_entries,
      max_entry_chars:
        input.config.memory.agents[input.identity.id]?.people?.max_entry_chars ?? input.config.memory.people.max_entry_chars,
    },
    systemTokenBudget,
    systemTokenTarget: Math.floor(MEMORY_PRESSURE_SOFT_RATIO * systemTokenBudget),
    opencodeCommand: input.opencodeCommand,
    opencodePrefixArgs: input.opencodePrefixArgs,
  })
}
