// omo 원본 omo-senpi `components/memory/commands/people-ask.ts`(oh-my-openagent 2253abb938)를 이식했다.
// 바꾼 점:
// - omo는 도구 없는 `senpi -p` quick 자식 프로세스(`--system-prompt PERSONA --tools none --no-extensions --no-skills
//   --no-prompt-templates --no-context-files`)를 띄운다. opencode에서는 facts 추출기(`../extractor.ts`)와 같이 숨은 에이전트
//   `memory-people-ask`(system은 PERSONA 원문, 모든 권한 거부)로 parentID 없는 내부 작업 세션을 만들어 한 턴 돌리고, 답을 읽은 뒤
//   그 세션을 지운다. context 훅이 그 요청을 omo 자식이 받는 것과 같게 줄인다: system은 PERSONA 하나, 도구는 0개,
//   메시지는 질문 프롬프트 하나이다. opencode 훅에는 순서를 정하는 옵션이 없다. 그래서 다른 훅이 먼저 넣은 메시지(예: todo 첫 턴
//   리마인더, QA E55 실측)는 여기서 뺀다. memory의 다른 훅은 그 세션에서 돌지 않는다(`register.ts`의 `skipSessionHooks`).
// - 모델은 같은 `resolveReflectionModel("quick", ...)`이고 thinking은 opencode variant이다. 모델이 없으면 omo처럼 ABSTENTION_LINE이다.
// - 기한(120초)이 지나면 세션을 멈추고 ABSTENTION_LINE이다(omo: 자식을 SIGKILL). 턴이 성공하지 않거나 답이 비면 ABSTENTION_LINE이다
//   (omo: 종료 코드가 0이 아니거나 출력이 빔). 답은 마지막 assistant 메시지의 text이다. 32K 한도는 omo와 같은 규칙이다
//   (`answerOf` 참고).
// Dialectic-lite: a quick child that answers one question about one person from
// the evidence the command already gathered (card, observations, /search hits).
//
// Read-only by construction: the child gets its evidence inline, runs with no
// tools, and its answer is rendered through the command's notify seam, so it
// never enters model context. Abstention is the default register: an honest
// "I don't know" outranks a guess.
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"
import { internalSessionMetadata } from "../../internal-session.ts"
import type { Settings } from "../../options.ts"
import { memoryConfig } from "../worker/config"
import { createModelRegistry } from "../worker/model-registry"
import { resolveReflectionModel } from "../worker/resolve-model"

export const PEOPLE_ASK_AGENT = "memory-people-ask"
const QUICK_CATEGORY = "quick"
const DEFAULT_DEADLINE_MS = 120_000
const MAX_OUTPUT_BYTES = 32 * 1024

export const ABSTENTION_LINE = "I don't know: the memory holds no evidence that answers this."

export interface PeopleAskEvidence {
  readonly card: readonly string[]
  readonly observations: readonly string[]
  readonly searchHits: readonly string[]
}
export interface PeopleAskRequest {
  readonly slug: string
  readonly displayName: string
  readonly question: string
  readonly evidence: PeopleAskEvidence
}

export type PeopleAskRunner = (request: PeopleAskRequest) => Promise<string>

/** True when nothing in the memory can support an answer, so the child is never launched. */
export function hasNoEvidence(evidence: PeopleAskEvidence): boolean {
  return evidence.card.length === 0 && evidence.observations.length === 0 && evidence.searchHits.length === 0
}

export const PEOPLE_ASK_PERSONA = [
  "You answer one question about one person using ONLY the evidence supplied below.",
  'A confident "I don\'t know" is always correct: when the evidence does not settle the question, say so plainly and stop.',
  "Never invent a fact, never infer a trait the evidence does not state, and never speculate about intent.",
  "Cite the evidence you relied on by quoting its line. Keep the answer under 120 words.",
  "Explicit observations are stated facts; deductive, inductive, and contradiction observations are weaker and MUST be labelled as such when used.",
].join("\n")

export function buildAskPrompt(request: PeopleAskRequest): string {
  const sections = [
    `Person: ${request.displayName} (${request.slug})`,
    `Question: ${request.question}`,
    "",
    "CARD",
    ...(request.evidence.card.length === 0 ? ["(none)"] : request.evidence.card),
    "",
    "OBSERVATIONS",
    ...(request.evidence.observations.length === 0 ? ["(none)"] : request.evidence.observations),
    "",
    "SEARCH HITS",
    ...(request.evidence.searchHits.length === 0 ? ["(none)"] : request.evidence.searchHits),
  ]
  return sections.join("\n")
}

type Context = {
  readonly agent: Pick<Plugin.Context["agent"], "transform">
  readonly model: Pick<Plugin.Context["model"], "list">
  readonly permission: Pick<Plugin.Context["permission"], "hook">
  readonly session: Pick<Plugin.Context["session"], "hook" | "create" | "prompt" | "wait" | "interrupt" | "get" | "context" | "remove">
  readonly location: { readonly directory: string }
}

/** `--ask` 자식 에이전트와 그 세션의 훅을 등록하고 production runner를 돌려준다. */
export async function registerPeopleAsk(
  ctx: Context,
  deps: {
    readonly settings: Pick<Settings, "categories" | "excludeModels" | "memory">
    readonly warn: (error: unknown) => void
    /** 테스트만 넘긴다. 기본값은 omo의 120초이다. */
    readonly deadlineMs?: number
  },
): Promise<{ readonly runner: PeopleAskRunner; readonly isAsking: (sessionID: string) => boolean }> {
  const asking = new Map<string, string>()
  await ctx.agent.transform((editor) => {
    editor.update(PEOPLE_ASK_AGENT, (item) => {
      item.description = "Answers one question about one person from the memory evidence it is given."
      item.mode = "subagent"
      item.hidden = true
      item.system = PEOPLE_ASK_PERSONA
      item.permissions = [{ action: "*", resource: "*", effect: "deny" }]
    })
  })
  await ctx.session.hook("context", (event: Pick<SessionContext, "sessionID" | "tools" | "system" | "messages">) => {
    const prompt = asking.get(event.sessionID)
    if (prompt === undefined) return
    for (const name of Object.keys(event.tools)) delete event.tools[name]
    event.system.splice(0, event.system.length, ...event.system.filter((part) => part.type === "text" && part.text === PEOPLE_ASK_PERSONA))
    event.messages.splice(0, event.messages.length, ...event.messages.filter((message) =>
      message.role === "user" && message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") === prompt))
  })
  // opencode는 사용자 전역 권한을 에이전트 규칙 뒤에 붙인다. 그래서 이 에이전트의 거부를 이 훅으로도 지킨다.
  await ctx.permission.hook("evaluate", (event) => {
    if (event.agent !== PEOPLE_ASK_AGENT || event.effect === "deny") return
    event.effect = "deny"
    event.message = `The ${PEOPLE_ASK_AGENT} agent runs with no tools.`
  })

  const runner: PeopleAskRunner = async (request) => {
    const models = (await ctx.model.list({ location: { directory: ctx.location.directory } })).data
    const resolution = resolveReflectionModel(QUICK_CATEGORY, memoryConfig(deps.settings).config, createModelRegistry(models))
    if (resolution.kind !== "resolved") return ABSTENTION_LINE
    const separator = resolution.model.indexOf("/")
    const child = await ctx.session.create({
      agent: PEOPLE_ASK_AGENT,
      model: {
        providerID: resolution.model.slice(0, separator),
        id: resolution.model.slice(separator + 1),
        ...(resolution.thinking === undefined ? {} : { variant: resolution.thinking }),
      },
      title: "memory people ask",
      location: { directory: ctx.location.directory },
      metadata: internalSessionMetadata(PEOPLE_ASK_AGENT),
    })
    const prompt = buildAskPrompt(request)
    asking.set(child.id, prompt)
    try {
      await ctx.session.prompt({ sessionID: child.id, text: prompt })
      const deadline = Promise.withResolvers<"deadline">()
      const timer = setTimeout(() => deadline.resolve("deadline"), deps.deadlineMs ?? DEFAULT_DEADLINE_MS)
      const ended = await Promise.race([ctx.session.wait({ sessionID: child.id }).then(() => "idle" as const), deadline.promise]).finally(() =>
        clearTimeout(timer))
      if (ended === "deadline") {
        await ctx.session.interrupt({ sessionID: child.id }).catch(deps.warn)
        return ABSTENTION_LINE
      }
      if ((await ctx.session.get({ sessionID: child.id })).outcome !== "succeeded") return ABSTENTION_LINE
      const answer = answerOf(await ctx.session.context({ sessionID: child.id }))
      return answer.length === 0 ? ABSTENTION_LINE : answer
    } finally {
      asking.delete(child.id)
      await ctx.session.remove({ sessionID: child.id }).catch(deps.warn)
    }
  }
  return { runner, isAsking: (sessionID) => asking.has(sessionID) }
}

/**
 * 마지막 assistant 메시지의 text 조각이다(omo: 자식의 stdout). omo `runChild`는 모은 문자열의 길이(UTF-16 코드 단위)가
 * `MAX_OUTPUT_BYTES` 미만인 동안 stdout chunk를 통째로 붙이고, 자르지 않는다. 여기는 답이 한 번에 오므로 text 조각을
 * chunk로 보고 같은 규칙을 쓴다.
 */
function answerOf(messages: readonly unknown[]): string {
  const last = messages.findLast((message) => isRecord(message) && message.type === "assistant")
  const content = isRecord(last) && Array.isArray(last.content) ? last.content : []
  let text = ""
  for (const part of content) {
    if (isRecord(part) && part.type === "text" && typeof part.text === "string" && text.length < MAX_OUTPUT_BYTES) text += part.text
  }
  return text.trim()
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
