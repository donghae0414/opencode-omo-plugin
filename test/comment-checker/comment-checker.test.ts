import { describe, expect, test } from "bun:test"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  COMMENT_CHECKER_COULD_NOT_RUN, COMMENT_CHECKER_FEEDBACK_HEADER, COMMENT_CHECKER_UNAVAILABLE, createCommentChecker,
} from "../../src/comment-checker/hook"
import {
  COMMENT_CHECKER_ENV_KEY, COMMENT_CHECKER_VERSION_MARKER, resolveCommentCheckerBinary,
} from "../../src/comment-checker/resolver"
import { parsePatchEdits, runCommentChecker, type CheckResult, type HookInput } from "../../src/comment-checker/runner"
import { currentBoot } from "../../src/goal/store"
import { setupPlugin } from "../../src/server"
import { createFakeServerContext } from "../helpers/fake-context"

type After = ToolHooks["execute.after"]
type Completed = Extract<After, { readonly status: "completed" }>

const DIR = "/work"
const COMMENTED = "// add one to x\nexport const y = (x: number) => x + 1\n"
const WARNING = "COMMENT/DOCSTRING DETECTED\n<comments>...</comments>"

function completed(tool: string, input: unknown, messageID = "msg_1"): Completed {
  return {
    tool, codemode: false, input, status: "completed", result: { content: [{ type: "text", text: "ok" }] },
    sessionID: "ses_cc" as After["sessionID"], agent: "build" as After["agent"],
    messageID: messageID as After["messageID"], id: "call_1" as After["id"],
  }
}

const contentTexts = (event: Completed) =>
  typeof event.result.content === "string" ? [event.result.content]
    : (event.result.content ?? []).map((part) => "text" in part ? part.text : "")

function resultText(event: Completed) {
  const content = event.result.content
  return typeof content === "string" ? content : (content ?? []).map((part) => "text" in part ? part.text : "").join("")
}

function harness(results: (input: HookInput) => CheckResult = () => ({ hasComments: true, message: WARNING }),
  binary: string | null = "/bin/comment-checker") {
  const checked: HookInput[] = []
  const logs: string[] = []
  let lookups = 0
  const hook = createCommentChecker(DIR, {
    resolveBinary: () => {
      lookups++
      return binary
    },
    check: async (_path, input) => {
      checked.push(input)
      return results(input)
    },
    warn: (message) => { logs.push(String(message)) },
  })
  return { hook, checked, logs, lookups: () => lookups }
}

describe("comment-checker hook", () => {
  test("a write with a flagged comment keeps its result and gets the warning appended under the omo header", async () => {
    // given
    const { hook, checked } = harness()
    const event = completed("write", { path: "src/a.ts", content: COMMENTED })

    // when
    await hook.after(event)

    // then
    expect(checked).toEqual([{
      session_id: "ses_cc", tool_name: "write", transcript_path: "", cwd: DIR, hook_event_name: "PostToolUse",
      tool_input: { file_path: "/work/src/a.ts", content: COMMENTED },
    }])
    expect(contentTexts(event)).toEqual(["ok", `${COMMENT_CHECKER_FEEDBACK_HEADER} /work/src/a.ts:\n${WARNING}`])
  })

  test("an edit sends oldString and newString; a clean result leaves the tool result unchanged", async () => {
    // given
    const { hook, checked } = harness(() => ({ hasComments: false, message: "" }))
    const event = completed("edit", { path: "/work/b.ts", oldString: "a", newString: "b" })

    // when
    await hook.after(event)

    // then
    expect(checked.map((input) => [input.tool_name, input.tool_input])).toEqual([
      ["edit", { file_path: "/work/b.ts", old_string: "a", new_string: "b" }],
    ])
    expect(resultText(event)).toBe("ok")
  })

  test("a file reported in a turn is not checked again in that turn, but is checked again in the next turn", async () => {
    // given
    const { hook, checked } = harness()
    const first = completed("write", { path: "a.ts", content: COMMENTED }, "msg_1")
    const again = completed("edit", { path: "a.ts", oldString: "x", newString: "// y" }, "msg_1")
    const next = completed("edit", { path: "a.ts", oldString: "x", newString: "// y" }, "msg_2")

    // when
    await hook.after(first)
    await hook.after(again)
    await hook.after(next)

    // then
    expect(checked).toHaveLength(2)
    expect(resultText(again)).toBe("ok")
    expect(resultText(next)).toContain(COMMENT_CHECKER_FEEDBACK_HEADER)
  })

  test("failed tools and other tools are not checked and do not look up the binary", async () => {
    // given
    const { hook, checked, lookups } = harness()
    const failed = { ...completed("write", { path: "a.ts", content: COMMENTED }), status: "error", error: {} } as unknown as After

    // when
    await hook.after(failed)
    await hook.after(completed("read", { path: "a.ts" }))

    // then
    expect(checked).toHaveLength(0)
    expect(lookups()).toBe(0)
  })

  test("with no binary, edits succeed unchanged, the lookup runs once and one line is logged", async () => {
    // given
    const { hook, checked, logs, lookups } = harness(undefined, null)
    const first = completed("write", { path: "a.ts", content: COMMENTED }, "msg_1")
    const second = completed("write", { path: "b.ts", content: COMMENTED }, "msg_2")

    // when
    await Promise.all([hook.after(first), hook.after(completed("write", { path: "c.ts", content: COMMENTED }))])
    await hook.after(second)

    // then
    expect(checked).toHaveLength(0)
    expect(lookups()).toBe(1)
    expect(logs).toEqual([COMMENT_CHECKER_UNAVAILABLE])
    expect(resultText(first)).toBe("ok")
    expect(resultText(second)).toBe("ok")
  })

  test("a checker that cannot start is logged once and never run again", async () => {
    // given
    const { hook, checked, logs } = harness(() => ({ hasComments: false, message: "", failure: { exitCode: null, stderr: "EACCES" } }))
    const first = completed("write", { path: "a.ts", content: COMMENTED }, "msg_1")

    // when
    await hook.after(first)
    await hook.after(completed("write", { path: "b.ts", content: COMMENTED }, "msg_2"))

    // then
    expect(checked).toHaveLength(1)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toStartWith(`${COMMENT_CHECKER_COULD_NOT_RUN} {"binaryPath":"/bin/comment-checker","exitCode":null,`)
    expect(resultText(first)).toBe("ok")
  })

  test("when the checker fails on a later file of a patch, the warning of an earlier file is still appended", async () => {
    // given
    const { hook, checked, logs } = harness((input) => input.tool_input.file_path === "/work/a.ts"
      ? { hasComments: true, message: WARNING }
      : { hasComments: false, message: "", failure: { exitCode: null, stderr: "ENOENT" } })
    const patchText = "*** Begin Patch\n*** Add File: a.ts\n+// a\n*** Add File: b.ts\n+// b\n*** Add File: c.ts\n+// c\n*** End Patch"
    const event = completed("patch", { patchText })

    // when
    await hook.after(event)

    // then
    expect(checked.map((input) => input.tool_input.file_path)).toEqual(["/work/a.ts", "/work/b.ts"])
    expect(contentTexts(event)).toEqual(["ok", `${COMMENT_CHECKER_FEEDBACK_HEADER} /work/a.ts:\n${WARNING}`])
    expect(logs).toHaveLength(1)
  })

  test("each flagged file is its own text block; a Code Mode string output gets each warning after a blank line", async () => {
    // given
    const { hook } = harness()
    const patchText = "*** Begin Patch\n*** Add File: a.ts\n+// a\n*** Add File: b.ts\n+// b\n*** End Patch"
    const event = { ...completed("patch", { patchText }), codemode: true }
    event.result = { ...event.result, output: "done" }

    // when
    await hook.after(event)

    // then
    const a = `${COMMENT_CHECKER_FEEDBACK_HEADER} /work/a.ts:\n${WARNING}`
    const b = `${COMMENT_CHECKER_FEEDBACK_HEADER} /work/b.ts:\n${WARNING}`
    expect(contentTexts(event)).toEqual(["ok", a, b])
    expect(event.result.output).toBe(`done\n\n${a}\n\n${b}`)
  })

  test("after reset, a file reported in the current message is checked again", async () => {
    // given
    const { hook, checked } = harness()
    await hook.after(completed("write", { path: "a.ts", content: COMMENTED }))

    // when
    hook.reset("ses_cc")
    await hook.after(completed("write", { path: "a.ts", content: COMMENTED }))

    // then
    expect(checked).toHaveLength(2)
  })

  test("a patch checks an added file as a write and an updated or moved file as an edit, and skips a deleted file", async () => {
    // given
    const { hook, checked } = harness(() => ({ hasComments: false, message: "" }))
    const patchText = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+// new",
      "+export const x = 1",
      "*** Update File: src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-const a = 1",
      "+const a = 2 // two",
      "*** Delete File: src/gone.ts",
      "*** End Patch",
    ].join("\n")

    // when
    await hook.after(completed("patch", { patchText }))

    // then
    expect(checked.map((input) => [input.tool_name, input.tool_input])).toEqual([
      ["write", { file_path: "/work/src/new.ts", content: "// new\nexport const x = 1\n" }],
      ["edit", { file_path: "/work/src/renamed.ts", old_string: "const a = 1\n", new_string: "const a = 2 // two\n" }],
    ])
  })
})

describe("parsePatchEdits", () => {
  test("an update with only removed lines has nothing to check", () => {
    expect(parsePatchEdits("*** Begin Patch\n*** Update File: a.ts\n@@\n-gone\n*** End Patch")).toEqual([])
  })
})

describe("resolveCommentCheckerBinary", () => {
  const none = { existsSync: () => false, requireModule: () => { throw new Error("missing") }, pathLookup: () => null }

  test("an absolute OMO_COMMENT_CHECKER_BIN that exists wins over every other location", () => {
    const found = resolveCommentCheckerBinary({
      env: { [COMMENT_CHECKER_ENV_KEY]: "/opt/cc" }, existsSync: (path) => path === "/opt/cc",
      requireModule: () => ({ getBinaryPath: () => "/pkg/cc" }), pathLookup: () => "/usr/bin/comment-checker",
    })
    expect(found).toBe("/opt/cc")
  })

  test("a relative or missing env path falls through to the npm package, then PATH", () => {
    const pkg = resolveCommentCheckerBinary({
      env: { [COMMENT_CHECKER_ENV_KEY]: "cc" }, existsSync: (path) => path === "/pkg/cc" || path === "cc",
      requireModule: () => ({ getBinaryPath: () => "/pkg/cc" }), pathLookup: () => "/usr/bin/comment-checker",
    })
    const fromPath = resolveCommentCheckerBinary({
      ...none, env: {}, requireModule: () => ({ getBinaryPath: () => { throw new Error("no platform package") } }),
      pathLookup: () => "/usr/bin/comment-checker",
    })
    expect([pkg, fromPath]).toEqual(["/pkg/cc", "/usr/bin/comment-checker"])
  })

  test("the omo cache under XDG_CACHE_HOME is the last location, and nothing found is null", () => {
    const cached = "/xdg/oh-my-opencode/bin/comment-checker"
    expect(resolveCommentCheckerBinary({
      ...none, env: { XDG_CACHE_HOME: "/xdg" }, platform: "linux", existsSync: (path) => path === cached,
      readFile: (path) => path === `/xdg/oh-my-opencode/bin/${COMMENT_CHECKER_VERSION_MARKER}` ? "0.8.0\n" : "",
    })).toBe(cached)
    expect(resolveCommentCheckerBinary({ ...none, env: {}, homedir: "/home/u", platform: "linux" })).toBeNull()
  })

  test("a cached binary without the 0.8.0 version marker, or with another version, is not used", () => {
    const options = { ...none, env: { XDG_CACHE_HOME: "/xdg" }, platform: "linux" as const, existsSync: () => true }
    const missing = resolveCommentCheckerBinary({ ...options, readFile: () => { throw new Error("ENOENT") } })
    const older = resolveCommentCheckerBinary({ ...options, readFile: () => "0.7.0\n" })
    expect([missing, older]).toEqual([null, null])
  })

  test("a package load error that is not a missing module is thrown; a missing module falls through to PATH", () => {
    const pathLookup = () => "/usr/bin/comment-checker"
    expect(() => resolveCommentCheckerBinary({
      ...none, env: {}, pathLookup, requireModule: () => { throw { code: "ERR_REQUIRE_ESM" } },
    })).toThrow()
    expect(resolveCommentCheckerBinary({
      ...none, env: {}, pathLookup, requireModule: () => { throw { code: "MODULE_NOT_FOUND" } },
    })).toBe("/usr/bin/comment-checker")
  })

  test("the npm dependency provides a binary for this platform", () => {
    expect(resolveCommentCheckerBinary({ env: {}, pathLookup: () => null })).toMatch(/comment-checker(\.exe)?$/)
  })
})

describe("runCommentChecker with the real binary", () => {
  const binary = resolveCommentCheckerBinary({ env: {}, pathLookup: () => null })
  const input = (content: string): HookInput => ({
    session_id: "s", tool_name: "write", transcript_path: "", cwd: "/tmp", hook_event_name: "PostToolUse",
    tool_input: { file_path: "/tmp/a.ts", content },
  })

  test("a memo comment exits 2 with the warning; clean code is no comments", async () => {
    expect(binary).not.toBeNull()
    const flagged = await runCommentChecker(binary!, input(COMMENTED))
    const clean = await runCommentChecker(binary!, input("export const y = 1\n"))
    expect(flagged.hasComments).toBe(true)
    expect(flagged.message).toContain("add one to x")
    expect(clean).toEqual({ hasComments: false, message: "" })
  })

  test("a binary that no longer exists is not run and is not a failure", async () => {
    expect(await runCommentChecker("/nonexistent/comment-checker", input(COMMENTED))).toEqual({ hasComments: false, message: "" })
  })

  test("a file that cannot be executed is a failure that never started", async () => {
    // given
    const dir = await mkdtemp(join(tmpdir(), "omo-cc-"))
    const path = join(dir, "comment-checker")
    await writeFile(path, "not a program")
    await chmod(path, 0o644)

    try {
      // when
      const result = await runCommentChecker(path, input(COMMENTED))

      // then
      expect(result.hasComments).toBe(false)
      expect(result.failure?.exitCode).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe("plugin registration", () => {
  test("setupPlugin checks a write through the real binary and appends the feedback", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "omo-cc-plugin-"))
    await mkdir(join(root, "src"))
    const host = createFakeServerContext({ directory: root })
    const setup = await setupPlugin({ ...host.context, options: { lsp: { enabled: false } } }, {
      boot: currentBoot(), warn: () => {}, clock: host.clock,
    })
    const event = completed("write", { path: "src/a.ts", content: COMMENTED })

    try {
      // when
      await host.fireTool("execute.after", event)

      // then
      expect(resultText(event)).toContain(`${COMMENT_CHECKER_FEEDBACK_HEADER} ${join(root, "src", "a.ts")}:`)
    } finally {
      await setup.stopLsp?.()
      await rm(root, { recursive: true, force: true })
    }
  })
})
