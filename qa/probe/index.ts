import { Plugin, Rpc } from "@opencode/plugin"
import type { SessionContext, SessionRequest } from "@opencode/plugin/promise/session"
import { createHash } from "node:crypto"
import { setupE58 } from "./e58.ts"

// QA-only plugin: the server API has no tool list and no view of a model request, so this reports the registered tool
// names and, per session, the messages of each primary request after every plugin's context hook, over RPC.
export const toolProbeRpc = Rpc.define({
  id: "qa-tool-probe",
  methods: {
    tools: {
      input: { type: "object" },
      output: { type: "object", required: ["names"], properties: { names: { type: "array", items: { type: "string" } } } },
    },
    permissions: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: { type: "string" } } },
      output: { type: "object", required: ["evaluations"], properties: { evaluations: { type: "array", items: { type: "object" } } } },
    },
    contexts: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: { type: "string" }, kind: { enum: ["primary", "title", "generate", "compaction"] } } },
      output: { type: "object", required: ["requests"], properties: { requests: { type: "array", items: { type: "object" } } } },
    },
    e58: {
      input: { type: "object", required: ["action"], properties: { action: { type: "string" }, sessionID: { type: "string" }, path: { type: "string" }, hint: { type: "string" } } },
      output: { type: "object" },
    },
    toolEvents: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: { type: "string" } } },
      output: { type: "object", required: ["events"], properties: { events: { type: "array", items: { type: "object" } } } },
    },
    sessions: {
      input: { type: "object" },
      output: { type: "object", required: ["sessionIDs"], properties: { sessionIDs: { type: "array", items: { type: "string" } } } },
    },
    pushes: {
      input: { type: "object" },
      output: { type: "object", required: ["pushes"], properties: { pushes: { type: "array", items: { type: "object" } } } },
    },
    list: {
      input: { type: "object", properties: { cursor: { type: "string" } } },
      output: { type: "object", required: ["page"], properties: { page: { type: "object" } } },
    },
    generateFailure: {
      input: { type: "object", properties: { fail: { type: "boolean" } } },
      output: { type: "object", required: ["attempts"], properties: { attempts: { type: "number" } } },
    },
    httpEvents: {
      input: { type: "object", required: ["sessionID"], properties: { sessionID: { type: "string" } } },
      output: { type: "object", required: ["events"], properties: { events: { type: "array", items: { type: "object" } } } },
    },
    generateReplies: {
      input: { type: "object" },
      output: { type: "object", required: ["replies"], properties: { replies: { type: "array", items: { type: "string" } } } },
    },
  },
  events: {},
} as const)

type Result = { readonly name: string; readonly type: string; readonly blocks: readonly string[] }
type Part = {
  readonly type: string; readonly head: string; readonly tail: string; readonly length: number; readonly sha256: string; readonly instructions: readonly string[]
}
type Seen = {
  readonly id?: string; readonly role: string; readonly head: string; readonly tail: string; readonly length: number; readonly results: readonly Result[]
}

type ResultValue = Extract<SessionContext["messages"][number]["content"][number], { readonly type: "tool-result" }>["result"]

function blocks(result: ResultValue) {
  if (result.type === "text" && typeof result.value === "string") return [result.value.slice(-2000)]
  if (result.type === "content") return result.value.map((block) => (block.type === "text" ? block.text.slice(-2000) : `[${block.type}]`))
  return []
}

export default Plugin.define({
  id: toolProbeRpc.id,
  async setup(ctx) {
    const e58 = setupE58()
    const requests = new Map<string, Array<{
      readonly at: number
      readonly model: string; readonly task?: string; readonly tools: readonly string[]; readonly system: readonly Part[]; readonly messages: readonly Seen[]
    }>>()
    // 이 플러그인은 검사 대상 플러그인 뒤에 로드한다. 그래서 이 훅은 대상 플러그인이 바꾼 요청을 본다.
    // 기록이 작도록 각 메시지의 앞부분, 끝부분, 길이를 남긴다. 도구 결과마다 도구 이름, 결과 형식, 텍스트 블록마다의 끝부분을 남긴다.
    // 모델에게 보이는 도구 이름과 `task` 도구의 설명(에이전트·category 목록 포함)도 남긴다. system part마다 앞부분, 끝부분, 길이를 남긴다(memory projection 확인용).
    // system part마다 전체 텍스트의 `Instructions from: <경로>` 줄의 경로도 남긴다(규칙 주입의 중복 확인용, E216).
    const capture = (kind: string, event: SessionRequest, tools: SessionContext["tools"] = {}) => {
      const messages = event.messages.map((message) => {
        const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
        const results = message.content.flatMap((part) =>
          part.type === "tool-result" ? [{ name: part.name, type: part.result.type, blocks: blocks(part.result) }] : [])
        return { ...(message.id === undefined ? {} : { id: message.id }), role: message.role, head: text.slice(0, 80), tail: text.slice(-6000), length: text.length, sha256: createHash("sha256").update(text).digest("hex"), results }
      })
      const system = event.system.map((part) => {
        const text = part.type === "text" ? part.text : ""
        const instructions = [...text.matchAll(/^Instructions from: (.+)$/gm)].map((match) => match[1]!)
        return { type: part.type, head: text.slice(0, 200), tail: text.slice(-6000), length: text.length, sha256: createHash("sha256").update(text).digest("hex"), instructions }
      })
      const task = tools.task?.description
      const key = `${kind}:${event.sessionID}`
      requests.set(key, [...requests.get(key) ?? [], { at: Date.now(), model: event.model.id, ...(task ? { task } : {}), tools: Object.keys(tools), system, messages }])
    }
    await ctx.session.hook("context", async (event) => {
      capture("primary", event, event.tools)
      await e58.child(event)
    })
    // 켜 두면 `generate` 요청(플러그인의 압축 요약)의 HTTP 호출을 보내지 않고 400 오류로 답한다. opencode는 훅이 준 `response`를
    // 그대로 쓴다(`packages/core/src/session/model-request.ts:557-562`). 시도 수를 센다.
    let failGenerate = false
    let generateAttempts = 0
    // E212: 세션마다 공급자 HTTP 요청과 응답의 종류와 시각을 남긴다. 응답이 있으면 그 요청은 모델까지 갔다.
    const httpEvents = new Map<string, Array<{ readonly phase: string; readonly kind: string; readonly at: number; readonly status?: number }>>()
    const recordHttp = (sessionID: string, entry: { readonly phase: string; readonly kind: string; readonly status?: number }) =>
      httpEvents.set(sessionID, [...httpEvents.get(sessionID) ?? [], { ...entry, at: Date.now() }])
    await ctx.session.hook("http.request", async (event) => {
      recordHttp(event.sessionID, { phase: "request", kind: event.kind })
      // E94: workflow 노드 세션의 주 요청 본문에 이 표시가 있으면 보내지 않고 400 오류로 답한다. 그 노드의 실행은 실패로 끝난다.
      // 부모 세션의 요청도 정의 JSON으로 같은 표시를 가지므로 노드 세션(내부 세션 표시 `workflow`)만 본다.
      if (event.kind === "primary" && (await event.request.clone().text()).includes("E94-FAIL-MARKER") &&
          (await ctx.session.get({ sessionID: event.sessionID })).metadata?.["opencode-omo-plugin.internal"] === "workflow") {
        event.response = new Response(JSON.stringify({ error: { message: "QA forced failure for E94-FAIL-MARKER", type: "invalid_request_error" } }), {
          status: 400, headers: { "content-type": "application/json" },
        })
        return
      }
      if (event.kind !== "generate") return
      generateAttempts++
      if (!failGenerate) return
      event.response = new Response(JSON.stringify({ error: { message: "Invalid request: tools.0.function.parameters must be an object", type: "invalid_request_error" } }), {
        status: 400, headers: { "content-type": "application/json" },
      })
    })
    // `generate` 요청(플러그인의 압축 요약)마다 공급자 응답 본문의 원문을 남긴다. 복제본을 읽으므로 opencode가 받는 응답은 바뀌지 않는다.
    const generateReplies: Array<Promise<string>> = []
    await ctx.session.hook("http.response", (event) => {
      recordHttp(event.sessionID, { phase: "response", kind: event.kind, status: event.response.status })
      if (event.kind === "generate") generateReplies.push(event.response.clone().text())
    })
    await ctx.session.hook("title", (event) => capture("title", event))
    await ctx.session.hook("generate", (event) => capture("generate", event, event.tools))
    await ctx.session.hook("compaction", async (event) => {
      capture("compaction", event, event.tools)
      await e58.compaction(event)
    })
    // 권한 평가마다 동작, 자원, 앞 플러그인의 훅이 지난 뒤의 결과를 남긴다. QA는 사람이 답할 수 없으므로 남은 `ask`는 기록한 뒤 `deny`로 바꾼다.
    const evaluations = new Map<string, Array<{ readonly action: string; readonly resources: readonly string[]; readonly effect: string }>>()
    await ctx.permission.hook("evaluate", (event) => {
      evaluations.set(event.sessionID, [...evaluations.get(event.sessionID) ?? [], { action: event.action, resources: [...event.resources], effect: event.effect }])
      if (event.effect === "ask") {
        event.effect = "deny"
        event.message = "qa-tool-probe denies permission requests that would wait for a person"
      }
    })
    // 도구 훅 입력을 그대로 남긴다(memory guard 테스트의 가짜 입력이 실제 모양을 따르는지 확인). 이 훅은 검사 대상 훅 뒤에 실행된다.
    const toolEvents = new Map<string, unknown[]>()
    const recordTool = (sessionID: string, entry: unknown) => toolEvents.set(sessionID, [...toolEvents.get(sessionID) ?? [], entry])
    await ctx.tool.hook("execute.before", async (event) => {
      recordTool(event.sessionID, { hook: "before", tool: event.tool, id: event.id, messageID: event.messageID, codemode: event.codemode, info: event.info !== undefined, input: event.input })
      await e58.tool(event)
    })
    await ctx.tool.hook("execute.after", (event) => {
      recordTool(event.sessionID, {
        hook: "after", tool: event.tool, id: event.id, messageID: event.messageID, codemode: event.codemode, info: event.info !== undefined, status: event.status, input: event.input,
        ...(event.status === "completed"
          ? {
              content: typeof event.result.content === "string" ? event.result.content.slice(-2000) : event.result.content?.map((part) => (part.type === "text" ? { type: "text", text: part.text.slice(-2000) } : { type: part.type })),
              // 앞의 훅이 결과를 줄였는지(압축 입구 상한) 보도록 텍스트 전체 길이를 남긴다.
              contentLength: typeof event.result.content === "string" ? event.result.content.length : (event.result.content ?? []).reduce((total, part) => total + (part.type === "text" ? part.text.length : 0), 0),
              // Code Mode 스크립트가 받는 값이다(영수증 알림 확인).
              ...(event.result.output === undefined ? {} : { output: event.result.output }),
              // 바깥 execute 결과의 안쪽 호출 목록과 스크립트 실패 표시이다(project memory nudge의 가짜 입력 확인).
              ...(Array.isArray(event.result.metadata?.["toolCalls"]) ? { toolCalls: event.result.metadata["toolCalls"] } : {}),
              ...(event.result.metadata?.["error"] === true ? { metadataError: true } : {}),
            }
          : { error: event.error.message }),
      })
    })
    // 푸시 `send` 훅 입력을 남긴다. opencode는 훅을 등록한 순서로 부른다(`packages/core/src/plugin/hooks.ts`). 이 프로브는 설정이 짧아
    // 검사 대상보다 먼저 등록될 수 있다. 그래서 훅 때의 `skip`, 나중에 같은 이벤트 객체에서 읽은 `skip`, 훅 때 그 세션을 읽은 결과를 함께 남긴다.
    const pushes: Array<{ readonly event: { readonly type: string; readonly sessionID: string; readonly skip: boolean }; readonly skip: boolean; readonly at: number; readonly session: Promise<{ readonly exists: boolean; readonly internal: boolean }> }> = []
    await ctx.experimental.push.hook("send", (event) => {
      const session = ctx.session.get({ sessionID: event.sessionID }).then(
        (info) => ({ exists: true, internal: info.metadata?.["opencode-omo-plugin.internal"] !== undefined }),
        () => ({ exists: false, internal: false }),
      )
      pushes.push({ event, skip: event.skip, at: Date.now(), session })
    })
    await ctx.rpc.register(toolProbeRpc, {
      async pushes() {
        return {
          pushes: await Promise.all(pushes.map(async (push) => ({
            type: push.event.type, sessionID: push.event.sessionID, skip: push.skip, finalSkip: push.event.skip, at: push.at, session: await push.session,
          }))),
        }
      },
      async tools() {
        return { names: (await ctx.tool.list()).map((tool) => tool.id) }
      },
      async generateFailure(input) {
        const { fail } = input as { readonly fail?: boolean }
        if (fail !== undefined) failGenerate = fail
        return { attempts: generateAttempts }
      },
      async generateReplies() {
        return { replies: await Promise.all(generateReplies) }
      },
      async httpEvents(input) {
        const { sessionID } = input as { readonly sessionID: string }
        return { events: httpEvents.get(sessionID) ?? [] }
      },
      async permissions(input) {
        const { sessionID } = input as { readonly sessionID: string }
        return { evaluations: evaluations.get(sessionID) ?? [] }
      },
      async toolEvents(input) {
        const { sessionID } = input as { readonly sessionID: string }
        return { events: toolEvents.get(sessionID) ?? [] }
      },
      async contexts(input) {
        const { sessionID, kind = "primary" } = input as { readonly sessionID: string; readonly kind?: string }
        return { requests: requests.get(`${kind}:${sessionID}`) ?? [] }
      },
      async e58(input) {
        return e58.control(input as Parameters<typeof e58.control>[0])
      },
      // 플러그인이 보는 `session.list`의 한 페이지 모양이다(이 디렉터리, 기본 limit). 세션마다 id와 `time.updated`의 형식과 값을,
      // cursor마다 키와 값을 돌려준다. RPC 출력에는 undefined를 넣을 수 없으므로 없는 값은 null이다.
      async list(input) {
        const { cursor } = input as { readonly cursor?: string }
        const page = await ctx.session.list({ directory: ctx.location.directory, ...(cursor === undefined ? {} : { cursor }) })
        const updated = (session: (typeof page.data)[number]) => (session.time as { readonly updated: unknown }).updated
        return {
          page: {
            sessions: page.data.map((session) => ({ id: session.id, updatedType: typeof updated(session), updated: updated(session) as number })),
            cursorKeys: Object.keys(page.cursor),
            next: page.cursor.next ?? null,
            previous: page.cursor.previous ?? null,
          },
        }
      },
      // 플러그인이 만들고 지운 세션(예: memory facts 추출)도 찾을 수 있도록 요청을 본 세션 id를 모두 돌려준다.
      async sessions() {
        return { sessionIDs: [...requests.keys()].filter(key => key.startsWith("primary:")).map(key => key.slice("primary:".length)) }
      },
    })
  },
})
