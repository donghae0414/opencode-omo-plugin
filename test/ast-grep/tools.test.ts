import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, isAbsolute, join } from "node:path"
import { AstGrepBinaryError, resolveAstGrepBinary } from "../../src/ast-grep/binary.ts"
import { registerAstGrepTools } from "../../src/ast-grep/register.ts"
import { AST_GREP_TOOLS, runAstGrepTool } from "../../src/ast-grep/tools.ts"
import { createFakeServerContext } from "../helpers/fake-context.ts"

const SOURCE = 'export function greet(name: string) {\n  console.log("hi", name)\n  return name\n}\n'
let directory = ""

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "omo-ast-grep-tools-"))
  await writeFile(join(directory, "greet.ts"), SOURCE)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function run(
  name: Parameters<typeof runAstGrepTool>[0],
  args: Record<string, unknown>,
  hooks?: Parameters<typeof runAstGrepTool>[2]["hooks"],
) {
  const result = await runAstGrepTool(name, args, { directory, hooks })
  return { ...result, payload: JSON.parse(result.content) }
}

/** 등록한 도구를 opencode처럼 실행한다. assert 호출을 기록하고, deny에 있는 action이면 거부한다. */
async function runRegistered(name: string, args: Record<string, unknown>, deny: readonly string[] = []) {
  const host = createFakeServerContext()
  const asked: { action: string; resources: readonly string[] }[] = []
  const permission = {
    assert: async ({ action, resources }: { action: string; resources: readonly string[] }) => {
      asked.push({ action, resources })
      if (deny.includes(action)) throw new Error(`denied by rule: ${action} *`)
    },
  }
  await registerAstGrepTools(host.context.tool, permission, directory, AST_GREP_TOOLS)
  const tool = host.tools().find((candidate) => candidate.name === name)!
  const call = tool.execute(args, {
    sessionID: "s", agent: "build", messageID: "m", id: "c", signal: new AbortController().signal,
  } as Parameters<typeof tool.execute>[1])
  return { call, asked }
}

const LATE_SOURCE = 'export const late = (n: string) => console.log("hi", n)\n'

/** 권한 검사 중에 일치하는 새 파일을 만든다. 예: `ask` 응답을 기다리는 동안 다른 프로세스가 파일을 쓴다. */
const createLateFile = { onPreviewComplete: () => writeFile(join(directory, "late.ts"), LATE_SOURCE) }

describe("ast-grep binary", () => {
  test("resolves the native binary of the @ast-grep/cli dependency by absolute path, never sg", () => {
    // when
    const path = resolveAstGrepBinary()

    // then
    expect(isAbsolute(path)).toBe(true)
    expect(path).toContain(join("node_modules", "@ast-grep", `cli-${process.platform}`))
    expect(basename(path)).toBe(process.platform === "win32" ? "ast-grep.exe" : "ast-grep")
  })

  test("a missing binary is a BINARY_NOT_FOUND result with the reason", async () => {
    // when
    const result = await runAstGrepTool("ast_grep_search", { pattern: "x", language: "typescript", paths: ["."] }, {
      directory,
      resolveBinary: () => { throw new AstGrepBinaryError("ast-grep binary not found: test") },
    })

    // then
    expect(JSON.parse(result.content).error).toMatchObject({ code: "BINARY_NOT_FOUND", message: "ast-grep binary not found: test" })
    expect(result.metadata).toEqual({ ok: false, code: "BINARY_NOT_FOUND" })
  })
})

describe("ast_grep_search", () => {
  test("finds a call in the location directory and reports paths relative to it", async () => {
    // when
    const { payload, metadata } = await run("ast_grep_search", {
      pattern: "console.log($$$ARGS)", language: "typescript", paths: ["."],
    })

    // then
    expect(metadata).toEqual({ ok: true })
    expect(payload).toMatchObject({ ok: true, kind: "search", workdir: directory, counts: { returnedMatches: 1 } })
    expect(payload.matches[0]).toMatchObject({
      path: "greet.ts", text: 'console.log("hi", name)', range: { start: { line: 2, column: 2 } },
      metavariables: { multi: { ARGS: '"hi", name' } },
    })
  })

  test("rejects input that breaks the schema as INVALID_ARGUMENT", async () => {
    // when
    const { payload } = await run("ast_grep_search", { pattern: "x", language: "typescript", paths: [] })

    // then
    expect(payload.error).toMatchObject({ code: "INVALID_ARGUMENT", message: "paths must have 1-64 entries" })
  })
})

describe("ast_grep_rewrite", () => {
  const rename = { pattern: "console.log($$$ARGS)", rewrite: "logger.info($$$ARGS)", language: "typescript", paths: ["greet.ts"] }

  test("previews by default and leaves the file untouched", async () => {
    // when
    const { payload } = await run("ast_grep_rewrite", rename)

    // then
    expect(payload).toMatchObject({ ok: true, applied: false, counts: { plannedMatches: 1, plannedFiles: 1 } })
    expect(payload.matches[0].replacement).toBe('logger.info("hi", name)')
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE)
  })

  test("apply writes the rewrite", async () => {
    // when
    const { payload } = await run("ast_grep_rewrite", { ...rename, apply: true })

    // then
    expect(payload).toMatchObject({ ok: true, applied: true, application: { performed: true } })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
  })

  test("under an edit deny rule, apply is rejected and the file is unchanged", async () => {
    // when
    const { call, asked } = await runRegistered("ast_grep_rewrite", { ...rename, apply: true }, ["edit"])

    // then
    await expect(call).rejects.toThrow("denied by rule: edit *")
    expect(asked).toEqual([{ action: "edit", resources: ["greet.ts"] }])
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE)
  })

  test("a file outside the location directory asks external_directory for its directory before edit", async () => {
    // given
    const outside = await mkdtemp(join(tmpdir(), "omo-ast-grep-outside-"))
    const outsideFile = join(outside, "far.ts")
    await writeFile(outsideFile, SOURCE)

    try {
      // when
      const { call, asked } = await runRegistered("ast_grep_rewrite", {
        ...rename, paths: ["greet.ts", outsideFile], apply: true,
      })

      // then
      expect(JSON.parse(String((await call).content))).toMatchObject({ ok: true, applied: true })
      expect(asked).toEqual([
        { action: "external_directory", resources: [join(outside, "*")] },
        { action: "edit", resources: [outsideFile, "greet.ts"] },
      ])
      expect(await readFile(outsideFile, "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  test("like upstream, apply searches paths again and also writes a matching file created during the permission check", async () => {
    // when
    const { payload } = await run("ast_grep_rewrite", { ...rename, paths: ["."], apply: true }, createLateFile)

    // then: counts stay preview-based
    expect(payload).toMatchObject({ ok: true, applied: true, counts: { plannedFiles: 1 } })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
    expect(await readFile(join(directory, "late.ts"), "utf8")).toBe(LATE_SOURCE.replace("console.log", "logger.info"))
  })

  test("time spent waiting in the permission check does not count against timeoutMs", async () => {
    // given: the hook waits longer than the whole timeoutMs, as a slow `ask` answer does
    const slowAnswer = { onPreviewComplete: () => Bun.sleep(1_500) }

    // when
    const { payload } = await run("ast_grep_rewrite", { ...rename, apply: true, timeoutMs: 1_000 }, slowAnswer)

    // then
    expect(payload).toMatchObject({ ok: true, applied: true })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
  })

  test("a rewrite that names a metavariable the pattern did not capture is refused before ast-grep runs", async () => {
    // when
    const { payload } = await run("ast_grep_rewrite", { ...rename, rewrite: "logger.info($OTHER)", apply: true })

    // then
    expect(payload.error).toMatchObject({ code: "REWRITE_UNBOUND_METAVARIABLE", phase: "preflight" })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE)
  })
})

describe("ast_grep_scan", () => {
  const rule = "id: no-console\nlanguage: typescript\nrule:\n  pattern: console.log($$$ARGS)\nfix: logger.info($$$ARGS)\n"

  test("scans with inline rules as a dry run", async () => {
    // when
    const { payload } = await run("ast_grep_scan", { inlineRules: rule, paths: ["."] })

    // then
    expect(payload).toMatchObject({ ok: true, kind: "scan", applied: false, counts: { plannedMatches: 1 } })
    expect(payload.matches[0]).toMatchObject({ path: "greet.ts", rule: { ruleId: "no-console" } })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE)
  })

  test("a rule file relative to the location directory applies its fix", async () => {
    // given
    await writeFile(join(directory, "rule.yml"), rule)

    // when
    const { payload } = await run("ast_grep_scan", { ruleFile: "rule.yml", paths: ["greet.ts"], apply: true })

    // then
    expect(payload).toMatchObject({ ok: true, applied: true })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
  })

  test("under an edit deny rule, scan apply is rejected and the file is unchanged", async () => {
    // when
    const { call, asked } = await runRegistered("ast_grep_scan", { inlineRules: rule, paths: ["."], apply: true }, ["edit"])

    // then
    await expect(call).rejects.toThrow("denied by rule: edit *")
    expect(asked).toEqual([{ action: "edit", resources: ["greet.ts"] }])
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE)
  })

  test("like upstream, scan apply searches paths again and also writes a matching file created during the permission check", async () => {
    // when
    const { payload } = await run("ast_grep_scan", { inlineRules: rule, paths: ["."], apply: true }, createLateFile)

    // then: counts stay preview-based
    expect(payload).toMatchObject({ ok: true, applied: true, counts: { plannedFiles: 1 } })
    expect(await readFile(join(directory, "greet.ts"), "utf8")).toBe(SOURCE.replace("console.log", "logger.info"))
    expect(await readFile(join(directory, "late.ts"), "utf8")).toBe(LATE_SOURCE.replace("console.log", "logger.info"))
  })

  test("time spent waiting in the permission check does not count against the scan timeoutMs", async () => {
    // given
    const slowAnswer = { onPreviewComplete: () => Bun.sleep(1_500) }

    // when
    const { payload } = await run("ast_grep_scan", { inlineRules: rule, paths: ["."], apply: true, timeoutMs: 1_000 }, slowAnswer)

    // then
    expect(payload).toMatchObject({ ok: true, applied: true })
  })

  test.each([
    ["both rule sources", { ruleFile: "rule.yml", inlineRules: rule }],
    ["no rule source", {}],
  ])("%s is INVALID_ARGUMENT", async (_, source) => {
    // when
    const { payload } = await run("ast_grep_scan", { ...source, paths: ["."] })

    // then
    expect(payload.error).toMatchObject({
      code: "INVALID_ARGUMENT", message: "Exactly one of ruleFile or inlineRules must be provided",
    })
  })
})
