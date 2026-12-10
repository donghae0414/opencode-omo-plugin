import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LSP_TOOLS, createLspRuntime, type LspToolName } from "../../src/lsp/tools.ts"

let root = ""
let runtime: ReturnType<typeof createLspRuntime>
const tool = (name: LspToolName) => LSP_TOOLS.find((item) => item.name === name)!

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "omo-lsp-tools-"))
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "fixture", private: true }))
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }))
  await writeFile(join(root, "greet.ts"), "export function greet(name: string): string {\n  return `hi ${name}`\n}\n")
  await writeFile(join(root, "main.ts"), 'import { greet } from "./greet"\n\nconst count: number = greet("a")\nconsole.log(count)\n')
  runtime = createLspRuntime(root)
})

afterAll(async () => {
  await runtime.stop()
  await rm(root, { recursive: true, force: true })
})

describe("lsp tools on a TypeScript fixture", () => {
  test("lsp_diagnostics reports the type error in main.ts", async () => {
    // when
    const result = await runtime.run(tool("lsp_diagnostics"), { filePath: "main.ts", severity: "error" })

    // then
    expect(result.content).toContain("error[typescript] (2322) at 3:6")
    expect(result.metadata.totalDiagnostics).toBe(1)
  }, 60_000)

  test("lsp_goto_definition resolves greet to greet.ts line 1", async () => {
    // when
    const result = await runtime.run(tool("lsp_goto_definition"), { filePath: "main.ts", line: 3, character: 22 })

    // then
    expect(result.content).toBe(`${join(root, "greet.ts")}:1:0`)
  }, 60_000)

  test("lsp_find_references lists the declaration, the import and the call", async () => {
    // when
    const result = await runtime.run(tool("lsp_find_references"), { filePath: "greet.ts", line: 1, character: 16 })

    // then
    expect(result.metadata.totalReferences).toBe(3)
    expect(result.content).toContain(`${join(root, "main.ts")}:3:22`)
  }, 60_000)

  test("lsp_symbols outlines a document and searches the workspace", async () => {
    // when
    const outline = await runtime.run(tool("lsp_symbols"), { filePath: "greet.ts", scope: "document" })
    const search = await runtime.run(tool("lsp_symbols"), { filePath: "main.ts", scope: "workspace", query: "greet" })

    // then
    expect(outline.content).toBe("greet (Function) - line 1")
    expect(search.content).toContain(`greet (Function) - ${join(root, "greet.ts")}:1:`)
  }, 60_000)

  test("a file type with no configured server returns the lookup message instead of throwing", async () => {
    // given
    await writeFile(join(root, "notes.unknownext"), "x")

    // when
    const result = await runtime.run(tool("lsp_symbols"), { filePath: "notes.unknownext", scope: "document" })

    // then
    expect(result.content).toStartWith("No LSP server configured for extension: .unknownext")
    expect(result.metadata.errorKind).toBe("missing_dependency")
  })
})
