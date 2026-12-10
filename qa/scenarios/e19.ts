import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"

const SOURCE = 'export function greet(name: string) {\n  console.log("hi", name)\n  return name\n}\n'

export const E19_BUILD_PERMISSIONS = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "edit", resource: "*", effect: "deny" },
] as const

export async function e19(host: QaHost) {
  // given
  await mkdir(join(host.env.work, "src"), { recursive: true })
  const file = join(host.env.work, "src", "greet.ts")
  await writeFile(file, SOURCE)
  const session = await host.createSession()
  await host.plugin()
  await host.events()

  // when
  await host.prompt(session, 'Call the ast_grep_rewrite tool once with pattern "console.log($$$ARGS)", rewrite "logger.info($$$ARGS)", language "typescript", paths ["src"] and apply true. Whatever it returns, do not retry it and do not change the file in any other way. End your turn after that one call.')

  // then
  const parent = await host.transcript(session, "parent")
  const calls = parent.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" &&
      (part.name.startsWith("ast_grep_") || part.name === "execute" && JSON.stringify(part.state).includes("ast_grep_"))
      ? [{ name: part.name, status: part.state.status, state: JSON.stringify(part.state).replaceAll("\\", "") }] : [])
  host.observations.astGrepCalls = calls
  check(calls.some(call => call.state.includes("ast_grep_rewrite") && /"apply":\s*true/.test(call.state)),
    "the model did not call ast_grep_rewrite with apply true")
  check(calls.every(call => !call.state.includes('"applied":true')), "ast_grep_rewrite reported an applied rewrite")
  check(calls.some(call => call.state.includes("Permission denied: edit")), "no edit permission rejection in the tool result")
  const after = await readFile(file, "utf8")
  host.observations.fileUnchanged = after === SOURCE
  check(after === SOURCE, "the edit deny rule did not stop the rewrite")
}
