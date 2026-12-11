import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { extname, resolve } from "node:path"
import type { ToolExecutionResult } from "./tools.ts"

const MUTATION_TOOLS = new Set(["write", "edit", "patch"])
const PATCH_TARGET = /^\*\*\* (Add File|Update File|Move to): (.+)$/
const CONCURRENCY = 4

type AfterEvent = ToolHooks["execute.after"]
type ToolResult = Extract<AfterEvent, { readonly status: "completed" }>["result"]
type Content = Exclude<ToolResult["content"], string | undefined>[number]
export type Diagnose = (filePath: string) => Promise<ToolExecutionResult>

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function editedPaths(tool: string, input: unknown): string[] {
  if (tool === "write" || tool === "edit") {
    return isRecord(input) && typeof input.path === "string" && input.path ? [input.path] : []
  }
  if (tool !== "patch") return []
  const text = typeof input === "string" ? input : isRecord(input) ? input.patchText : undefined
  if (typeof text !== "string") return []
  const paths: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = PATCH_TARGET.exec(line.trim())
    if (!match?.[2]) continue
    // A moved file only exists at its new path, which follows its `*** Update File:` line.
    if (match[1] === "Move to") paths.pop()
    paths.push(match[2].trim())
  }
  return [...new Set(paths)]
}

export function appendNotes(result: ToolResult, notes: readonly string[], codemode: boolean): ToolResult {
  const text = notes.join("")
  return appendTextBlocks(result, [text], text, codemode)
}

/** `blocks`를 결과 content 뒤에 text 블록으로 하나씩 붙인다. 문자열 `output`(Code Mode가 스크립트에 주는 값)에는 `outputText`를 붙인다. */
export function appendTextBlocks(
  result: ToolResult, blocks: readonly string[], outputText: string, codemode: boolean,
): ToolResult {
  const content: Content[] = typeof result.content === "string" ? [{ type: "text", text: result.content }]
    : result.content?.length ? [...result.content]
    : [{ type: "text", text: typeof result.output === "string" ? result.output : JSON.stringify(result.output) ?? "" }]
  const { output, ...rest } = result
  return {
    ...rest,
    content: [...content, ...blocks.map((text): Content => ({ type: "text", text }))],
    // Code Mode hands a script `output`, not `content`: a string output carries the notes, and a structured one
    // (patch's empty object) is dropped so the script gets the content text.
    ...(typeof output === "string" ? { output: output + outputText } : output === undefined || codemode ? {} : { output }),
  }
}

type SessionCache = { readonly notConfigured: Set<string>; readonly notInstalled: Set<string> }

/**
 * Post-edit diagnostics: after `write`, `edit` or `patch` succeeds, each edited file is checked for errors and any
 * found are appended to the tool result. Per session, a file type with no configured server is remembered so its
 * next edits cost nothing, and a server that is not installed is reported once.
 */
export function createPostEditDiagnostics(directory: string, diagnose: Diagnose) {
  const sessions = new Map<string, SessionCache>()
  const cacheFor = (sessionID: string) => {
    let cache = sessions.get(sessionID)
    if (!cache) {
      cache = { notConfigured: new Set(), notInstalled: new Set() }
      sessions.set(sessionID, cache)
    }
    return cache
  }

  async function check(cache: SessionCache, filePath: string): Promise<string | undefined> {
    const extension = extname(filePath).toLowerCase()
    if (cache.notConfigured.has(extension)) return undefined
    let result: ToolExecutionResult
    try {
      result = await diagnose(resolve(directory, filePath))
    } catch (error) { // no-excuse-ok: catch -- a failed check is reported to the model; the edit itself succeeded
      return `\n\nLSP diagnostics could not run for ${filePath} (the edit itself is not affected): ${
        error instanceof Error ? error.message : String(error)}`
    }
    const availability = result.metadata.availability
    if (isRecord(availability) && availability.kind === "not_configured") {
      cache.notConfigured.add(extension)
      return undefined
    }
    if (isRecord(availability) && availability.kind === "not_installed" && typeof availability.serverId === "string") {
      if (cache.notInstalled.has(availability.serverId)) return undefined
      cache.notInstalled.add(availability.serverId)
      return `\n\nLSP note for ${filePath} (the edit itself is not affected):\n${result.content}`
    }
    if (result.metadata.errorKind === "freshness_timeout") {
      return `\n\nLSP note for ${filePath} (the edit itself is not affected):\n${result.content}`
    }
    if (result.metadata.totalDiagnostics === 0) return undefined
    return `\n\nLSP errors detected in ${filePath}, please fix:\n${result.content}`
  }

  return {
    async after(event: AfterEvent) {
      if (event.status !== "completed" || !MUTATION_TOOLS.has(event.tool)) return
      const paths = editedPaths(event.tool, event.input)
      if (!paths.length) return
      const cache = cacheFor(event.sessionID)
      const notes: (string | undefined)[] = []
      for (let start = 0; start < paths.length; start += CONCURRENCY) {
        notes.push(...await Promise.all(paths.slice(start, start + CONCURRENCY).map(path => check(cache, path))))
      }
      const found = notes.filter(note => note !== undefined)
      if (found.length) event.result = appendNotes(event.result, found, event.codemode)
    },
    reset(sessionID: string) {
      sessions.delete(sessionID)
    },
  }
}
