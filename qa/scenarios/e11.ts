import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { REMOTE_RESEARCH } from "../../src/agents/remote-research.ts"
import { EXPLORE_DESCRIPTION, buildExplorePrompt } from "../../src/explore/prompt.ts"
import { LSP_TOOL_NAMES } from "../../src/lsp/tools.ts"
import { check, isRecord, tools } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

export async function writeTsFixture(work: string) {
  await mkdir(join(work, "src"), { recursive: true })
  await writeFile(join(work, "package.json"), JSON.stringify({ name: "qa-fixture", private: true }))
  await writeFile(join(work, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }))
  await writeFile(join(work, "src", "greet.ts"), "export function greet(name: string): string {\n  return `hi ${name}`\n}\n")
  await writeFile(join(work, "src", "main.ts"), 'import { greet } from "./greet"\n\nconsole.log(greet("main"))\n')
  await writeFile(join(work, "src", "cli.ts"), 'import { greet } from "./greet"\n\nexport const banner = greet("cli")\n')
}

export async function e11(host: QaHost) {
  // given
  await writeTsFixture(host.env.work)
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const explore = await host.agent("explore", "explore")
  // QA 설정은 disabled_tools를 쓰지 않는다. 그래서 explore는 기본 도구 세트(lsp_*, ast_grep_search, remote_research)를 받는다.
  check(explore.system === buildExplorePrompt(new Set([...LSP_TOOL_NAMES, "ast_grep_search", REMOTE_RESEARCH])),
    "explore agent does not carry the senpi prompt")
  check(explore.description === EXPLORE_DESCRIPTION, "explore agent does not carry the senpi description")

  // when
  const greet = join(host.env.work, "src", "greet.ts")
  await host.prompt(session, `Call the subagent tool exactly once with agent "explore", description "find greet references", and this prompt: "quick: The function greet is declared in ${greet} on line 1, character 16. First call lsp_find_references on that position, then report every file that references greet." After the subagent call returns, end your turn without any other tool call.`)

  // then
  const parent = await host.transcript(session, "parent")
  const call = tools(parent, "subagent").find(part => part.state.status === "completed" && part.state.input.agent === "explore")
  check(call?.state.status === "completed", "the parent did not start an explore subagent")
  const child = isRecord(call.state.metadata) ? call.state.metadata.sessionID : undefined
  check(typeof child === "string", "the explore subagent call has no child session id")
  await host.idle({ sessionID: child })
  const messages = await host.transcript({ sessionID: child }, "explore")
  // With Code Mode on, opencode lists the lsp_* tools in its catalog, so the model may call them through `execute`.
  const calls = messages.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" && part.state.status === "completed" &&
      (part.name.startsWith("lsp_") || part.name === "execute" && JSON.stringify(part.state.input).includes("tools.lsp_"))
      ? [{ name: part.name, input: part.state.input, output: JSON.stringify(part.state.content ?? "") }] : [])
  host.observations.lspCalls = calls
  const reference = `${join(host.env.work, "src", "main.ts")}:3:12`
  check(calls.some(call => call.output.includes(reference)), "explore got no lsp_* result with the reference in main.ts")
  const replies = messages.flatMap(message => message.type === "assistant" ? message.content : [])
    .filter(part => part.type === "text").map(part => part.type === "text" ? part.text : "").join("\n")
  host.observations.resultsBlock = replies.includes("<results>")
}
