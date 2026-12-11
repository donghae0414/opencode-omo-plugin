import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"
import { check } from "../lib/e2e-host.ts"
import type { QaHost } from "../lib/e2e-host.ts"
import { writeTsFixture } from "./e11.ts"

const MUTATIONS = new Set(["edit", "write", "patch"])

function edits(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap(message => message.type === "assistant" ? message.content : [])
    .flatMap(part => part.type === "tool" && part.state.status === "completed" &&
      (MUTATIONS.has(part.name) || part.name === "execute" && /tools\.(edit|write|patch)\b/.test(JSON.stringify(part.state.input)))
      ? [{ name: part.name, input: part.state.input, output: JSON.stringify(part.state.content ?? "") }] : [])
}

export async function e14(host: QaHost) {
  await writeTsFixture(host.env.work)
  const session = await host.createSession()
  await host.plugin()

  const main = join(host.env.work, "src", "main.ts")
  await host.prompt(session, `Make exactly one edit tool call on ${main}: replace the line \`console.log(greet("main"))\` with the two lines \`const count: number = greet("main")\` and \`console.log(count)\`. If you call it from a Code Mode program, return the edit call's result from the program. Do not fix anything afterwards and do not call any other tool; after that single call, reply with the tool result text you received and end your turn.`)
  const broken = await host.transcript(session, "introduce-error")
  const brokenEdits = edits(broken)
  host.observations.brokenEdits = brokenEdits
  check(brokenEdits.length === 1, "the model did not make exactly one completed edit to introduce the error")
  check(brokenEdits[0]?.output.includes("LSP errors detected in") && brokenEdits[0].output.includes("(2322)"),
    "no edit result carries the appended TS2322 error")

  await host.prompt(session, `Fix the existing type error with exactly one edit tool call on ${main}: replace \`const count: number = greet("main")\` with \`const count: string = greet("main")\`. If you use Code Mode, return the edit call's result from the program. Do not call any other tool; reply with the tool result and end your turn.`)
  const fixed = await host.transcript(session, "fix-error")
  const fixedEdits = edits(fixed.slice(broken.length))
  host.observations.fixedEdits = fixedEdits
  check(fixedEdits.length === 1, "the model did not make exactly one completed edit to fix the error")
  const output = fixedEdits[0]?.output
  check(output && !/LSP (errors detected|note|diagnostics could not run)|\(2322\)/.test(output),
    "the fix result still has an LSP error or did not get fresh diagnostics")
  check((await readFile(main, "utf8")).includes('const count: string = greet("main")'), "the file lacks the requested fix")
}
