// memory 사람용 명령을 opencode 명령으로 등록한다. senpi omo-senpi `components/memory/commands/register.ts`, `metadata.ts`
// (oh-my-openagent ceec5ecc4b)의 이름과 설명을 쓴다. 연결 코드는 이 패키지의 MIT 코드이다.
// senpi `/init`은 `/memory-init`이다(오너 결정 B1-Q1). `/agreements`는 `../agreements-command.ts`가 등록한다.
// opencode 명령에는 인자 힌트 칸이 없다. opencode 기본 명령(`/goal`, `/review`)처럼 senpi `argumentHint`를 설명 끝에 붙인다(오너 결정).
import type { Plugin } from "@opencode/plugin"
import { DOCTOR_DESCRIPTION, runDoctor } from "./doctor.ts"
import { DREAM_DESCRIPTION, DREAM_HINT, runDream } from "./dream.ts"
import { FACTS_DESCRIPTION, runFacts } from "./facts.ts"
import { REFLECT_DESCRIPTION, REFLECT_HINT, runReflect } from "./reflect.ts"
import { SLEEPTIME_DESCRIPTION, runSleeptime } from "./sleeptime.ts"
import { MEMFS_DESCRIPTION, runMemfs } from "./memfs.ts"
import { MEMORY_DESCRIPTION, runMemory } from "./memory.ts"
import { PALACE_DESCRIPTION, runPalace } from "./palace.ts"
import { PEOPLE_DESCRIPTION, PEOPLE_HINT, runPeople } from "./people.ts"
import { MEMORY_REPOSITORY_DESCRIPTION, MEMORY_REPOSITORY_SUBCOMMANDS, runMemoryRepository } from "./repository.ts"
import { SEARCH_DESCRIPTION, SEARCH_HINT, runSearch } from "./search.ts"
import { CommandOutput, type MemoryCommandDeps } from "./shared.ts"
import { INIT_DESCRIPTION, RECOMPILE_DESCRIPTION, REMEMBER_DESCRIPTION, runMemoryInit, runRecompile, runRemember } from "./turns.ts"

const COMMANDS: ReadonlyArray<{
  readonly name: string
  readonly description: string
  readonly hint: string
  readonly run: (deps: MemoryCommandDeps, sessionID: string, args: string) => Promise<void>
}> = [
  { name: "memory", description: MEMORY_DESCRIPTION, hint: "[adopt | doctor [--json] | unlock <lock path> [--force]]", run: runMemory },
  { name: "memfs", description: MEMFS_DESCRIPTION, hint: "<status|init|sync|repair|reset|backup|restore|diff|tokens>", run: runMemfs },
  { name: "remember", description: REMEMBER_DESCRIPTION, hint: "<text>", run: runRemember },
  { name: "memory-init", description: INIT_DESCRIPTION, hint: "", run: (deps, sessionID) => runMemoryInit(deps, sessionID) },
  {
    name: "doctor",
    description: DOCTOR_DESCRIPTION,
    hint: "[--json]",
    run: (deps, sessionID, args) => runDoctor(deps, new CommandOutput(deps, sessionID, "/doctor"), sessionID, args),
  },
  { name: "recompile", description: RECOMPILE_DESCRIPTION, hint: "", run: (deps, sessionID) => runRecompile(deps, sessionID) },
  {
    name: "memory-repository",
    description: MEMORY_REPOSITORY_DESCRIPTION,
    hint: `<${MEMORY_REPOSITORY_SUBCOMMANDS.join("|")}> [url]`,
    run: runMemoryRepository,
  },
  { name: "sleeptime", description: SLEEPTIME_DESCRIPTION, hint: "", run: (deps, sessionID) => runSleeptime(deps, sessionID) },
  { name: "reflect", description: REFLECT_DESCRIPTION, hint: REFLECT_HINT, run: runReflect },
  { name: "dream", description: DREAM_DESCRIPTION, hint: DREAM_HINT, run: runDream },
  // omo는 `people.enabled`를 등록이 아니라 실행할 때 본다(`commands/register.ts:54-56`). 여기도 늘 등록한다.
  { name: "people", description: PEOPLE_DESCRIPTION, hint: PEOPLE_HINT, run: runPeople },
  { name: "palace", description: PALACE_DESCRIPTION, hint: "", run: runPalace },
  { name: "facts", description: FACTS_DESCRIPTION, hint: "[retry [--conversation <id>]]", run: runFacts },
  { name: "search", description: SEARCH_DESCRIPTION, hint: SEARCH_HINT, run: runSearch },
]

/** senpi `argumentHint`를 붙인 설명이다. 힌트가 없는 명령은 설명만 있다. */
export function describeCommand(description: string, hint: string): string {
  return hint === "" ? description : `${description} ${hint}`
}

export function registerMemoryCommands(command: Pick<Plugin.Context["command"], "transform">, deps: MemoryCommandDeps) {
  return command.transform((editor) => {
    for (const item of COMMANDS)
      editor.add({
        name: item.name,
        description: describeCommand(item.description, item.hint),
        execute: ({ sessionID, prompt }) => item.run(deps, sessionID, prompt.text),
      })
  })
}
