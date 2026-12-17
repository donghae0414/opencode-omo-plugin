import { execFile } from "node:child_process"
import type { Plugin } from "@opencode/plugin"

export const REMOTE_RESEARCH = "remote_research"
// senpi는 큐레이션된 읽기 전용 에이전트에게 셸 대신 이 브로커를 준다. 이 플러그인의 읽기 전용 큐레이션 에이전트는 이 네 개이다.
export const REMOTE_RESEARCH_AGENTS: ReadonlySet<string> = new Set(["explore", "librarian", "plan-consultant", "plan-reviewer"])

export type ReadonlyCommand = { readonly program: "curl" | "gh"; readonly args: readonly string[] }
export type Executor = (command: ReadonlyCommand, cwd: string, timeoutSeconds: number, signal: AbortSignal) => Promise<string>

const MAX_ARGS = 64
const MAX_TIMEOUT_SECONDS = 120
const DEFAULT_TIMEOUT_SECONDS = 30
const MAX_BUFFER_BYTES = 512 * 1024
export const MAX_OUTPUT_BYTES = 50 * 1024
export const MAX_OUTPUT_LINES = 2000

export const REMOTE_RESEARCH_INPUT = {
  type: "object",
  properties: {
    program: { type: "string", enum: ["curl", "gh"], description: "Read-only client to invoke directly. No shell is used." },
    args: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: MAX_ARGS,
      description: "Argument vector. Shell syntax, writes, uploads, and mutation-capable flags are rejected.",
    },
    timeout_seconds: { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_SECONDS },
  },
  required: ["program", "args"],
  additionalProperties: false,
}

// 허용 목록과 한도는 senpi의 큐레이션된 읽기 전용 bash 브로커와 같다
// (oh-my-openagent packages/senpi-task/src/runners/in-process/curated-readonly-bash.ts, 커밋 3979885dd1).
const CURL_BOOLEAN_FLAGS = new Set([
  "-f", "--fail", "--fail-with-body", "-I", "--head", "-L", "--location", "--compressed", "--no-progress-meter",
  "-s", "--silent", "-S", "--show-error",
])
const CURL_VALUE_FLAGS = new Set(["--connect-timeout", "--max-time", "--retry", "--retry-delay", "-A", "--user-agent"])
const GH_SEARCH_KINDS = new Set(["code", "commits", "issues", "prs", "repos"])
const GH_SEARCH_BOOLEAN_FLAGS = new Set(["--archived", "--include-forks"])
const GH_SEARCH_VALUE_FLAGS = new Set([
  "--extension", "--filename", "--language", "--limit", "--match", "--order", "--owner", "--repo", "--sort", "--state",
  "--updated", "--visibility", "--json", "--jq", "--template",
])
const GH_VIEW_BOOLEAN_FLAGS = new Set(["--comments"])
const GH_VIEW_VALUE_FLAGS = new Set(["--json", "--jq", "--repo", "--template"])
const GH_API_BOOLEAN_FLAGS = new Set(["--include", "--paginate", "--slurp"])
const GH_API_VALUE_FLAGS = new Set(["--hostname", "--jq", "--template"])
const NONE = new Set<string>()

export class ReadonlyCommandError extends Error {
  override readonly name = "ReadonlyCommandError"
}

/** 실행할 argv를 반환한다. 요청이 읽기 전용 gh 또는 curl 조회가 아니면 오류를 던진다. */
export function planReadonlyCommand(request: { readonly program: unknown; readonly args: unknown }): ReadonlyCommand {
  const { program, args } = request
  if (Array.isArray(args) && args.length >= 1 && args.length <= MAX_ARGS && args.every((arg) => typeof arg === "string")) {
    // --disable이 첫 인자가 아니면 curl은 ~/.curlrc를 읽는다. 그 파일은 출력 파일이나 요청 본문을 추가할 수 있다.
    if (program === "curl" && readonlyCurl(args)) return { program, args: args[0] === "--version" ? args : ["--disable", ...args] }
    if (program === "gh" && readonlyGitHub(args)) return { program, args }
  }
  throw new ReadonlyCommandError(`The ${REMOTE_RESEARCH} tool accepts read-only GitHub and HTTPS retrieval operations only.`)
}

function readonlyCurl(args: readonly string[]): boolean {
  if (args.length === 1 && args[0] === "--version") return true
  let urls = 0
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg.startsWith("https://")) urls += 1
    else if (CURL_BOOLEAN_FLAGS.has(arg)) continue
    else if (CURL_VALUE_FLAGS.has(arg) && args[index + 1] !== undefined) index += 1
    else return false
  }
  return urls === 1
}

function readonlyGitHub(args: readonly string[]): boolean {
  if (args.length === 1 && args[0] === "--version") return true
  const [command, subcommand, ...rest] = args
  if (command === "search" && subcommand !== undefined && GH_SEARCH_KINDS.has(subcommand))
    return safeFlags(rest, GH_SEARCH_BOOLEAN_FLAGS, GH_SEARCH_VALUE_FLAGS, 1)
  if (command === "repo" && subcommand === "view") return safeFlags(rest, NONE, GH_VIEW_VALUE_FLAGS, 1)
  if ((command === "issue" || command === "pr") && subcommand === "view")
    return safeFlags(rest, GH_VIEW_BOOLEAN_FLAGS, GH_VIEW_VALUE_FLAGS, 1)
  if (command === "release" && (subcommand === "view" || subcommand === "list"))
    return safeFlags(rest, NONE, GH_VIEW_VALUE_FLAGS, 1)
  // --method, --field, --input, graphql이 없는 `gh api`는 GET 요청만 보낸다.
  if (command !== "api" || subcommand === undefined || subcommand === "graphql" || subcommand.startsWith("-")) return false
  return safeFlags(rest, GH_API_BOOLEAN_FLAGS, GH_API_VALUE_FLAGS, 0)
}

function safeFlags(args: readonly string[], booleans: ReadonlySet<string>, values: ReadonlySet<string>, maxPositionals: number) {
  let positionals = 0
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (!arg.startsWith("-")) {
      if (++positionals > maxPositionals) return false
    } else if (booleans.has(arg)) continue
    else if (values.has(arg) && args[index + 1] !== undefined) index += 1
    else return false
  }
  return true
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

function utf8Prefix(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text)
  let end = Math.min(maxBytes, bytes.length)
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end).toString("utf8")
}

/** `text`의 앞부분을 출력 한도 안에서 유지하고 잘라낸 양을 알린다. 그래서 한 줄 JSON도 시작 부분이 남는다. */
export function capOutput(text: string): string {
  const lines = text.split("\n")
  const totalBytes = Buffer.byteLength(text)
  if (lines.length <= MAX_OUTPUT_LINES && totalBytes <= MAX_OUTPUT_BYTES) return text
  const byLines = lines.length > MAX_OUTPUT_LINES
  // 안내문은 100바이트 미만이다. 그래서 이 예산이면 내용과 안내문의 합이 MAX_OUTPUT_BYTES 안에 있다.
  const budget = MAX_OUTPUT_BYTES - 128
  const kept: string[] = []
  let bytes = 0
  for (const line of lines.slice(0, MAX_OUTPUT_LINES - 1)) {
    const size = Buffer.byteLength(line) + (kept.length ? 1 : 0)
    if (bytes + size > budget) break
    kept.push(line)
    bytes += size
  }
  const content = kept.length ? kept.join("\n") : utf8Prefix(text, budget)
  const shown = byLines && kept.length
    ? `${kept.length} of ${lines.length} lines`
    : `${formatSize(Buffer.byteLength(content))} of ${formatSize(totalBytes)}`
  return `${content}\n[truncated: ${shown}. Narrow the request before retrying.]`
}

export const runReadonlyCommand: Executor = (command, cwd, timeoutSeconds, signal) =>
  new Promise((resolve, reject) => {
    execFile(command.program, [...command.args], {
      cwd,
      encoding: "utf8",
      maxBuffer: MAX_BUFFER_BYTES,
      timeout: timeoutSeconds * 1000,
      signal,
      windowsHide: true,
      env: { ...process.env, GH_PAGER: "cat", GH_PROMPT_DISABLED: "1", GIT_PAGER: "cat", PAGER: "cat" },
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new ReadonlyCommandError(`Read-only ${command.program} request failed: ${stderr.trim() || error.message}`, { cause: error }))
        return
      }
      resolve([stdout.trim(), stderr.trim()].filter(Boolean).join("\n") || "(no output)")
    })
  })

// opencode는 전부 거부된 도구를 에이전트의 도구 목록에서 뺀다. 그래서 다른 에이전트는 브로커를 보지 못한다.
export async function hideRemoteResearch(agent: Pick<Plugin.Context["agent"], "transform">) {
  await agent.transform((editor) => {
    for (const other of editor.list()) {
      if (!REMOTE_RESEARCH_AGENTS.has(other.id)) other.permissions.push({ action: REMOTE_RESEARCH, resource: "*", effect: "deny" })
    }
  })
}

export async function registerRemoteResearchTool(
  tool: Pick<Plugin.Context["tool"], "transform">,
  directory: string,
  execute: Executor = runReadonlyCommand,
) {
  await tool.transform((editor) => {
    editor.add({
      name: REMOTE_RESEARCH,
      description: "Run a structured read-only gh or curl request directly, without a shell or filesystem-writing flags. Structured read-only remote research through gh or curl; arbitrary shell commands are unavailable.",
      input: REMOTE_RESEARCH_INPUT,
      async execute(input, context) {
        // 다른 에이전트에는 이 도구를 거부한다. 사용자 규칙이 다시 허용할 수 있다. 그래서 브로커도 큐레이션 에이전트의 호출만 받는다.
        if (!REMOTE_RESEARCH_AGENTS.has(context.agent))
          throw new ReadonlyCommandError(`The ${REMOTE_RESEARCH} tool is available to the ${[...REMOTE_RESEARCH_AGENTS].join(", ")} agents only.`)
        // OpenCode는 execute 전에 JSON Schema를 검사한다. Promise 바인딩은 디코딩한 입력의 타입을 unknown으로 둔다.
        const request = input as { readonly program: unknown; readonly args: unknown; readonly timeout_seconds?: number }
        const command = planReadonlyCommand(request)
        try {
          const output = await execute(command, directory, request.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS, context.signal)
          return { content: capOutput(output), metadata: { program: command.program, args: command.args } }
        } catch (error) {
          if (error instanceof ReadonlyCommandError) throw new ReadonlyCommandError(capOutput(error.message), { cause: error })
          throw error
        }
      },
    })
  })
}
