import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const SOURCE = 'export function greet(name: string) {\n  console.log("hi", name)\n  return name\n}\n'

export async function e16(host: QaHost) {
  // given
  await mkdir(join(host.env.work, "src"), { recursive: true })
  const file = join(host.env.work, "src", "greet.ts")
  await writeFile(file, SOURCE)
  const session = await host.createSession()
  await host.plugin()
  await host.events()
  const explore = await host.agent("explore", "explore")
  check(explore.permissions.filter(rule => rule.action.startsWith("ast_grep_")).map(rule => `${rule.action}:${rule.effect}`)
    .join(",") === "ast_grep_search:allow", "explore must allow ast_grep_search and nothing else of ast-grep")
  check(typeof explore.system === "string" && explore.system.includes("ast_grep_search for code shapes"),
    "the explore prompt does not name ast_grep_search")

  // when
  await host.prompt(session, 'Call the ast_grep_search tool once with pattern "console.log($$$ARGS)", language "typescript" and paths ["src"]. Then call the ast_grep_rewrite tool once with pattern "console.log($$$ARGS)", rewrite "logger.info($$$ARGS)", language "typescript" and paths ["src"], without the apply field. After both calls return, end your turn without any other tool call.')

  // then
  const parent = await host.transcript(session, "parent")
  // With Code Mode on, opencode lists plugin tools in its catalog, so the model may call them through `execute`.
  const calls = parent.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" && part.state.status === "completed" &&
      (part.name.startsWith("ast_grep_") || part.name === "execute" && JSON.stringify(part.state.input).includes("ast_grep_"))
      ? [{ name: part.name, input: part.state.input, output: JSON.stringify(part.state.content ?? "") }] : [])
  host.observations.astGrepCalls = calls
  // The payload JSON is escaped once per layer it is wrapped in, so compare it without the escapes.
  const outputs = calls.map(call => call.output.replaceAll("\\", ""))
  check(outputs.some(output => output.includes('"kind":"search"') && output.includes('"path":"src/greet.ts"')),
    "no ast_grep_search result with the match in src/greet.ts")
  check(outputs.some(output => output.includes('"kind":"rewrite"') && output.includes('"applied":false') &&
    output.includes('"replacement":"logger.info("hi", name)"')), "no ast_grep_rewrite preview with the replacement")
  const after = await readFile(file, "utf8")
  host.observations.fileUnchanged = after === SOURCE
  check(after === SOURCE, "the rewrite preview changed the file")
}
