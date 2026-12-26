// senpi builtin/rules/index.ts와 builtin/rule-activation/(fd94da8ccd)을 opencode 훅으로 옮겼다. 고르는 규칙과 넣는 글은 원본과 같다.
// 수정:
// - 정적 주입: senpi `before_agent_start` 대신 `context` 훅이다. 블록은 시스템 프롬프트의 마지막 text part로 넣는다. senpi가 빼는
//   context file은 opencode가 시스템 프롬프트에 넣은 지시문(`Instructions from: <경로>` 줄)이다.
// - 동적 주입: senpi `tool_result` 대신 tool `execute.after` 훅이다. `patch`가 추가·수정한 파일도 대상이다. Code Mode 스크립트 안의
//   호출은 바꾸지 않는다.
// - 하위 디렉터리 AGENTS.md·CLAUDE.md(오너 결정): 프로젝트 안 파일의 `read` 뒤에는 opencode가 넣으므로 넣지 않는다. 프로젝트 밖 파일의
//   `read`에는 opencode가 넣지 않으므로 플러그인이 넣는다. `edit`·`write`·`patch` 뒤에는
//   디렉터리마다 AGENTS.md(없으면 CLAUDE.md)를 opencode `read`와 같은 synthetic 메시지(`metadata.instruction.paths`)로 넣는다.
//   그러면 뒤의 `read`에서 opencode가 같은 파일을 다시 넣지 않는다. opencode가 이미 넣은 파일은 건너뛴다.
// - rule-activation 알림: senpi 세션 항목 대신 TUI info 토스트이다.
// - 넣은 기록: senpi처럼 메모리에 둔다(AGENTS.md 상태 규칙 3). 압축이 끝나면(`session.compaction.ended`) 그 세션의 기록을 지운다.
import { readFileSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, parse, relative, resolve, sep } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import { parsePatchEdits } from "../comment-checker/runner.ts"
import type { Notice } from "../goal/notice.ts"
import { safeHook } from "../hooks.ts"
import type { Log, Warn } from "../hooks.ts"
import { resultBlocks } from "../tool-result.ts"
import { TRACKED_TOOLS } from "./constants.ts"
import { loadDynamicRules, loadStaticRules, RuleSession } from "./engine.ts"
import type { EngineEnvironment } from "./engine.ts"
import { formatDynamicBlock, formatStaticBlock } from "./format.ts"
import type { LoadedRule, RuleSource, RulesSettings } from "./types.ts"

type Context = Pick<Plugin.Context, "tool" | "event"> & {
  readonly session: Pick<Plugin.Context["session"], "hook" | "context" | "synthetic">
  readonly location: { readonly directory: string; readonly project: { readonly directory: string } }
}

type Deps = {
  readonly warn: Warn
  readonly log: Log
  readonly notify: (sessionID: string, notice: Notice) => Promise<void>
  readonly environment?: EngineEnvironment
}

/** opencode `InstructionDiscovery.render`가 지시문 파일마다 쓰는 첫 줄이다(`core/src/instruction-discovery.ts`). */
const OPENCODE_INSTRUCTION_LINE = /^Instructions from: (.+)$/gm

/** opencode `read`가 하위 디렉터리에서 찾아 넣는 파일 이름이다(`core/src/session/instructions.ts`). */
const OPENCODE_OWNED_SOURCES: ReadonlySet<RuleSource> = new Set(["AGENTS.md", "CLAUDE.md"])

/** opencode가 이보다 큰 지시문 파일은 넣지 않는다(`SessionInstructions.MAX_BYTES`). */
const OPENCODE_INSTRUCTION_MAX_BYTES = 512 * 1024

export async function registerRules(ctx: Context, settings: RulesSettings, deps: Deps) {
  if (settings.mode === "off") return
  const directory = ctx.location.directory
  const worktree = resolve(ctx.location.project.directory)
  // opencode `FileAccess.resolve`(core/src/file-access.ts)의 기준이다. 작업 디렉터리 안이나 프로젝트 디렉터리(파일 시스템 루트가 아닐 때)
  // 안의 경로는 프로젝트 안이다. 그 밖의 경로는 `externalDirectory`이고, opencode `read`는 그 파일의 지시문을 찾지 않는다
  // (core/src/session/instructions.ts `discover`).
  const outsideProject = (path: string) => !contains(directory, path) && (worktree === parse(worktree).root || !contains(worktree, path))
  const sessions = new Map<string, RuleSession>()
  // senpi `nativeContextPaths`이다. 요청마다 opencode가 시스템 프롬프트에 넣은 지시문 경로로 다시 만든다.
  const native = new Map<string, ReadonlySet<string>>()
  const sessionOf = (sessionID: string) => sessions.get(sessionID) ?? sessions.set(sessionID, new RuleSession()).get(sessionID)!
  const isNative = (sessionID: string, rule: LoadedRule) => {
    const paths = native.get(sessionID)
    return paths !== undefined && (paths.has(rule.path) || paths.has(rule.realPath))
  }

  await ctx.session.hook("context", safeHook(deps.warn, (event: SessionContext) => {
    native.set(event.sessionID, nativeInstructionPaths(event.system))
    if (settings.mode === "dynamic") return
    const session = sessionOf(event.sessionID)
    const rules = loadStaticRules(directory, deps.environment).rules.filter((rule) => {
      if (!isNative(event.sessionID, rule)) return true
      session.markStatic(rule)
      return false
    })
    // senpi처럼 요청마다 다시 넣는다. 넣은 기록은 동적 주입의 중복 제거에만 쓴다.
    const block = formatStaticBlock(rules, settings)
    if (block === "") return
    for (const rule of rules) session.markStatic(rule)
    event.system.push({ type: "text", text: block.replace(/^\n+/, "") })
  }))

  if (settings.mode !== "static") {
    await ctx.tool.hook("execute.after", safeHook(deps.warn, async (event: ToolHooks["execute.after"]) => {
      if (event.status !== "completed" || event.codemode || !TRACKED_TOOLS.has(event.tool)) return
      const targets = targetPaths(event.tool, event.input).map((path) => (isAbsolute(path) ? path : resolve(directory, path)))
      if (targets.length === 0) return
      const session = sessionOf(event.sessionID)
      const loaded = loadDynamicRules(targets, deps.environment).rules
      if (event.tool !== "read" || outsideProject(targets[0]!)) await injectInstructions(event.sessionID, loaded.filter((rule) => OPENCODE_OWNED_SOURCES.has(rule.source)))
      const rules = loaded.filter((rule) => {
        if (OPENCODE_OWNED_SOURCES.has(rule.source)) return false
        if (isNative(event.sessionID, rule)) {
          session.markStatic(rule)
          return false
        }
        return !session.isInjected(rule)
      })
      if (rules.length === 0) return
      const shown = relative(directory, targets[0]!)
      const block = formatDynamicBlock(rules, shown, settings)
      if (block === "") return
      for (const rule of rules) session.markDynamic(rule)
      event.result = { ...event.result, content: [...resultBlocks(event.result), { type: "text", text: block }] }
      const names = rules.map((rule) => rule.relativePath)
      deps.log(`rules injected ${JSON.stringify({ sessionID: event.sessionID, tool: event.tool, target: shown, rules: names })}`)
      await deps.notify(event.sessionID, {
        variant: "info",
        title: `Project rules · ${shown}`,
        message: `${names.length} ${names.length === 1 ? "instruction" : "instructions"} matched and injected for this tool result.\n${names.map((name) => `rule ${name}`).join("\n")}`,
      })
    }))
  }

  /**
   * 디렉터리마다 첫 파일(AGENTS.md, 없으면 CLAUDE.md) 하나를 고른다. 그 파일이 아직 없으면 opencode `read`와 같은 synthetic 메시지로 넣는다.
   * opencode처럼 그 디렉터리의 첫 파일이 이미 있으면 다음 파일(CLAUDE.md)을 넣지 않는다.
   */
  async function injectInstructions(sessionID: string, candidates: readonly LoadedRule[]) {
    const session = sessionOf(sessionID)
    const directories = new Set<string>()
    const chosen = candidates
      .filter((rule) => !directories.has(dirname(rule.path)) && directories.add(dirname(rule.path)))
      .filter((rule) => !isNative(sessionID, rule) && !session.isInjected(rule))
    if (chosen.length === 0) return
    // 같은 세션의 다른 도구 결과가 기록을 읽는 동안 같은 파일을 넣지 않게 먼저 기록한다.
    for (const rule of chosen) session.markDynamic(rule)
    const loaded = injectedInstructionPaths(await ctx.session.context({ sessionID: sessionID as never }))
    const files = chosen.flatMap((rule) => {
      if (loaded.has(rule.path) || loaded.has(rule.realPath)) return []
      const content = readFileSync(rule.path, "utf8")
      return Buffer.byteLength(content) > OPENCODE_INSTRUCTION_MAX_BYTES ? [] : [{ path: rule.realPath, content }]
    })
    if (files.length === 0) return
    const shown = files.map((item) => relative(directory, item.path))
    await ctx.session.synthetic({
      sessionID: sessionID as never,
      text: files.map((item) => `Instructions from: ${item.path}\n${item.content}`).join("\n\n"),
      description: `Loaded ${shown.join(", ")}`,
      metadata: { instruction: { paths: files.map((item) => item.path) } },
    })
    deps.log(`rules instructions injected ${JSON.stringify({ sessionID, files: shown })}`)
  }

  const events = ctx.event.subscribe({ types: ["session.compaction.ended", "session.deleted"] })
  void safeHook(deps.warn, async () => {
    for await (const event of events) {
      sessions.delete(event.data.sessionID)
      if (event.type === "session.deleted") native.delete(event.data.sessionID)
    }
  })()
}

/** opencode가 지시문을 넣은 synthetic 메시지의 `metadata.instruction.paths`이다(`core/src/session/instructions.ts` `previouslyInjected`). */
function injectedInstructionPaths(messages: readonly unknown[]): ReadonlySet<string> {
  const paths = new Set<string>()
  for (const message of messages) {
    const fields = message as { readonly type?: unknown; readonly metadata?: { readonly instruction?: { readonly paths?: unknown } } }
    const listed = fields.type === "synthetic" ? fields.metadata?.instruction?.paths : undefined
    if (Array.isArray(listed)) for (const path of listed) if (typeof path === "string") paths.add(path)
  }
  return paths
}

/** opencode `FSUtil.contains`(util/src/fs-util.ts)와 같다. 실제 경로가 아닌 글자 그대로의 경로로 본다. */
function contains(parent: string, child: string): boolean {
  const rest = relative(parent, child)
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`))
}

/** 도구 입력의 대상 파일 경로이다. `read`·`edit`·`write`는 `path`, `patch`는 추가·수정한 파일(이동한 파일은 새 경로)이다. */
function targetPaths(tool: string, input: unknown): string[] {
  const fields = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
  if (tool === "patch") return typeof fields.patchText === "string" ? [...new Set(parsePatchEdits(fields.patchText).map((edit) => edit.filePath))] : []
  return typeof fields.path === "string" && fields.path.length > 0 ? [fields.path] : []
}

/** 시스템 프롬프트의 text part에서 opencode 지시문 파일 경로와 그 실제 경로를 꺼낸다. */
function nativeInstructionPaths(system: SessionContext["system"]): ReadonlySet<string> {
  const paths = new Set<string>()
  for (const part of system) {
    if (part.type !== "text") continue
    for (const match of part.text.matchAll(OPENCODE_INSTRUCTION_LINE)) {
      const path = match[1]!
      paths.add(path)
      try {
        paths.add(realpathSync.native(path))
      } catch { // no-excuse-ok: catch -- a URL or a removed file has no real path; the listed path still counts
        continue
      }
    }
  }
  return paths
}
