import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { currentBoot } from "../../src/goal/store"
import { createPostEditDiagnostics, editedPaths } from "../../src/lsp/post-edit"
import { LSP_TOOLS, createLspRuntime } from "../../src/lsp/tools"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

type After = ToolHooks["execute.after"]
type Completed = Extract<After, { readonly status: "completed" }>

let root = ""
const BROKEN = 'import { greet } from "./greet"\n\nconst count: number = greet("a")\nconsole.log(count)\n'
const CLEAN = 'import { greet } from "./greet"\n\nconsole.log(greet("a"))\n'

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "omo-post-edit-"))
  await mkdir(join(root, "src"))
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }))
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }))
  await writeFile(join(root, "src", "greet.ts"), "export function greet(name: string): string {\n  return `hi ${name}`\n}\n")
  await writeFile(join(root, "src", "main.ts"), BROKEN)
  await writeFile(join(root, "src", "clean.ts"), CLEAN)
  await writeFile(join(root, "notes.unknownext"), "x")
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

function completed(tool: string, input: unknown, result: Completed["result"], codemode = false): Completed {
  return {
    tool, codemode, input, status: "completed", result,
    sessionID: "ses_post_edit" as After["sessionID"], agent: "build" as After["agent"],
    messageID: "msg_1" as After["messageID"], id: "call_1" as After["id"],
  }
}

async function plugin(options?: Record<string, unknown>) {
  const host = createFakeServerContext({ directory: root })
  const warnings: unknown[] = []
  const setup = await setupPlugin({ ...host.context, ...(options ? { options } : {}) }, {
    boot: currentBoot(), warn: (error) => { warnings.push(error) }, clock: host.clock,
  })
  return { host, warnings, stop: async () => { await setup.stopLsp?.() } }
}

describe("editedPaths", () => {
  test("write and edit name their path; a patch names added, updated and moved files but not deleted ones", () => {
    // given
    const patchText = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+export const x = 1",
      "*** Update File: src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: src/gone.ts",
      "*** Update File: src/kept.ts",
      "@@",
      "-c",
      "+d",
      "*** End Patch",
    ].join("\n")

    // when / then
    expect(editedPaths("write", { path: "a.ts", content: "" })).toEqual(["a.ts"])
    expect(editedPaths("edit", { path: "b.ts", oldString: "x", newString: "y" })).toEqual(["b.ts"])
    expect(editedPaths("patch", { patchText })).toEqual(["src/new.ts", "src/renamed.ts", "src/kept.ts"])
    expect(editedPaths("read", { path: "c.ts" })).toEqual([])
  })
})

describe("post-edit diagnostics through the plugin", () => {
  test("an edit that leaves a type error gets the error appended to its content and its string output", async () => {
    // given
    const { host, warnings, stop } = await plugin()
    const event = completed("edit", { path: "src/main.ts", oldString: "x", newString: "y" },
      { output: "Edited src/main.ts (1 replacement)" })

    // when
    await host.fireTool("execute.after", event)
    await stop()

    // then
    expect(warnings).toEqual([])
    const content = event.result.content as ReadonlyArray<{ readonly type: string; readonly text: string }>
    expect(content[0]).toEqual({ type: "text", text: "Edited src/main.ts (1 replacement)" })
    expect(content[1]?.text).toStartWith("\n\nLSP errors detected in src/main.ts, please fix:\nerror[typescript] (2322) at 3:6")
    expect(event.result.output).toBe(`Edited src/main.ts (1 replacement)${content[1]?.text}`)
  }, 60_000)

  test("a clean file and a failed edit leave the result untouched", async () => {
    // given
    const { host, stop } = await plugin()
    const clean = completed("write", { path: "src/clean.ts", content: CLEAN }, { output: "Wrote file successfully: src/clean.ts" })
    const failed: After = { ...completed("edit", { path: "src/main.ts" }, {}), status: "error", error: undefined as never }
    const before = clean.result

    // when
    await host.fireTool("execute.after", clean)
    await host.fireTool("execute.after", failed)
    await stop()

    // then
    expect(clean.result).toBe(before)
    expect(failed.status).toBe("error")
  }, 60_000)

  test("a Code Mode patch drops its empty structured output so the script sees the content with the errors", async () => {
    // given
    const { host, stop } = await plugin()
    const event = completed("patch", { patchText: "*** Begin Patch\n*** Update File: src/main.ts\n@@\n-a\n+b\n*** End Patch" },
      { output: {}, content: "Success. Updated the following files:\nM src/main.ts" }, true)

    // when
    await host.fireTool("execute.after", event)
    await stop()

    // then
    expect(event.result.output).toBeUndefined()
    const content = event.result.content as ReadonlyArray<{ readonly text: string }>
    expect(content.map((part) => part.text).join("")).toContain("LSP errors detected in src/main.ts")
  }, 60_000)

  for (const [label, options] of [
    ["lsp.diagnostics false", { lsp: { diagnostics: false } }],
    ["lsp.enabled false", { lsp: { enabled: false } }],
    ["lsp_diagnostics in disabled_tools", { disabled_tools: ["lsp_diagnostics"] }],
  ] as const) {
    test(`${label} turns post-edit diagnostics off`, async () => {
      // given
      const { host, stop } = await plugin(options)
      const event = completed("edit", { path: "src/main.ts" }, { output: "Edited src/main.ts (1 replacement)" })
      const before = event.result

      // when
      await host.fireTool("execute.after", event)
      await stop()

      // then
      expect(event.result).toBe(before)
    })
  }
})

describe("post-edit session cache", () => {
  test("an edit reports a freshness timeout without treating it as an error in the file", async () => {
    const postEdit = createPostEditDiagnostics(root, async () => ({
      content: "No fresh diagnostics received for src/main.ts within 3000ms.",
      metadata: { errorKind: "freshness_timeout", totalDiagnostics: 0 },
    }))
    const event = completed("edit", { path: "src/main.ts" }, { output: "Edited src/main.ts" }, true)

    await postEdit.after(event)

    expect(event.result.output).toContain("the edit itself is not affected")
    expect(event.result.output).toContain("No fresh diagnostics received")
    expect(event.result.output).not.toContain("LSP errors detected")
  })

  test("a file type with no configured server is looked up once per session, and compaction forgets it", async () => {
    // given
    const runtime = createLspRuntime(root)
    const diagnostics = LSP_TOOLS.find((tool) => tool.name === "lsp_diagnostics")!
    const checked: string[] = []
    const postEdit = createPostEditDiagnostics(root, (filePath) => {
      checked.push(filePath)
      return runtime.run(diagnostics, { filePath, severity: "error" })
    })
    const edit = () => completed("write", { path: "notes.unknownext", content: "x" }, { output: "Wrote" })

    // when
    const first = edit()
    await postEdit.after(first)
    await postEdit.after(edit())
    postEdit.reset(first.sessionID)
    await postEdit.after(edit())
    await runtime.stop()

    // then
    expect(first.result).toEqual({ output: "Wrote" })
    expect(checked).toEqual([join(root, "notes.unknownext"), join(root, "notes.unknownext")])
  })

  test("a server that is not installed is reported once per session as a note", async () => {
    // given
    const notInstalled = "LSP server 'typescript' is configured but NOT INSTALLED."
    const postEdit = createPostEditDiagnostics(root, async () => ({
      content: notInstalled,
      metadata: { errorKind: "missing_dependency", availability: { kind: "not_installed", serverId: "typescript" } },
    }))
    const first = completed("edit", { path: "src/a.ts" }, { output: "Edited src/a.ts" })
    const second = completed("edit", { path: "src/b.ts" }, { output: "Edited src/b.ts" })

    // when
    await postEdit.after(first)
    await postEdit.after(second)

    // then
    expect(first.result.output).toBe(`Edited src/a.ts\n\nLSP note for src/a.ts (the edit itself is not affected):\n${notInstalled}`)
    expect(second.result).toEqual({ output: "Edited src/b.ts" })
  })
})
