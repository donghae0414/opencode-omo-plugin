// senpi omo-senpi `index.ts:286-302`의 재귀 방지 sentinel(`SENPI_MEMORY_REFLECTION`)을 이 플러그인의 두 진입점에서 확인한다.
// - quick 자식(sentinel과 persona 파일): 플러그인 setup은 숨은 `memory-reflection` 에이전트와 그 요청 줄이기 훅만 등록한다.
// - fork 자식(sentinel만): setupPlugin은 memory 도구, memory 명령, memory 훅을 등록하지 않는다. 그래서 자식의 `opencode run` 프롬프트가
//   사용자 입력으로 세어지지 않고 자식이 다시 reflection을 시작하지 않는다.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { currentBoot } from "../../src/goal/store"
import { MEMORY_REFLECTION_AGENT, MEMORY_REFLECTION_PERSONA_ENV, MEMORY_REFLECTION_SENTINEL } from "../../src/memory/reflection-child"
import plugin, { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

const MEMORY_COMMANDS = ["memory", "memfs", "remember", "memory-init", "recompile", "memory-repository", "facts", "doctor", "reflect", "sleeptime"]

const saved = { sentinel: process.env[MEMORY_REFLECTION_SENTINEL], persona: process.env[MEMORY_REFLECTION_PERSONA_ENV] }
const roots: string[] = []
afterEach(async () => {
  for (const [name, value] of [[MEMORY_REFLECTION_SENTINEL, saved.sentinel], [MEMORY_REFLECTION_PERSONA_ENV, saved.persona]] as const) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fullPlugin() {
  const host = createFakeServerContext()
  const setup = await setupPlugin({ ...host.context, options: { lsp: { enabled: false } } }, { boot: currentBoot(), warn: () => {}, clock: host.clock })
  await setup.stop()
  return host
}

const memoryCommands = (host: ReturnType<typeof createFakeServerContext>) =>
  host.commands().map((command) => command.name).filter((name) => MEMORY_COMMANDS.includes(name))

describe("memory reflection child sentinel", () => {
  test("#given no sentinel #when the plugin is set up #then the memory tool and commands are registered", async () => {
    delete process.env[MEMORY_REFLECTION_SENTINEL]
    const host = await fullPlugin()
    expect(host.tools().some((tool) => tool.name === "memory")).toBe(true)
    expect(memoryCommands(host)).toContain("reflect")
  })

  test("#given the sentinel without a persona (fork child) #when setupPlugin runs #then no memory tool, command or hook is registered", async () => {
    process.env[MEMORY_REFLECTION_SENTINEL] = "1"
    delete process.env[MEMORY_REFLECTION_PERSONA_ENV]
    const host = await fullPlugin()
    expect(host.tools().some((tool) => tool.name === "memory")).toBe(false)
    expect(memoryCommands(host)).toEqual([])
    expect(host.agents().has(MEMORY_REFLECTION_AGENT)).toBe(false)
  })

  test("#given the sentinel and a persona file (quick child) #when the plugin setup runs #then only the memory-reflection agent and its context hook are registered", async () => {
    const root = await mkdtemp(join(tmpdir(), "omo-reflection-child-"))
    roots.push(root)
    const persona = join(root, "reflection-persona.md")
    await writeFile(persona, "You reflect on memory.", "utf8")
    process.env[MEMORY_REFLECTION_SENTINEL] = "1"
    process.env[MEMORY_REFLECTION_PERSONA_ENV] = persona
    const host = createFakeServerContext()
    await plugin.setup(host.context as never)
    expect([...host.agents().keys()].sort()).toEqual(["explore", MEMORY_REFLECTION_AGENT])
    expect(host.agents().get(MEMORY_REFLECTION_AGENT)?.system).toBe("You reflect on memory.")
    expect(host.tools()).toEqual([])
    expect(host.commands()).toEqual([])
    expect(host.hooks("context")).toBe(1)
    expect(host.hooks("prompt")).toBe(0)
    expect(host.hooks("experimental.idle")).toBe(0)
  })
})
