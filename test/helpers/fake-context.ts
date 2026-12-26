import type { Plugin, Rpc } from "@opencode/plugin"
import type { PushSend } from "@opencode/plugin/promise/push"
import type { ToolHooks } from "@opencode/plugin/promise/tool"
import type { Plugin as TuiPlugin } from "@opencode/plugin/tui"
import { createStore, produce } from "solid-js/store"

type ServerContext = Plugin.Context
type TuiContext = TuiPlugin.Context

type ToolEditor = Parameters<Parameters<ServerContext["tool"]["transform"]>[0]>[0]
type ToolInfo = ReturnType<ToolEditor["list"]>[number]
type CommandEditor = Parameters<Parameters<ServerContext["command"]["transform"]>[0]>[0]
type CommandDefinition = Parameters<CommandEditor["add"]>[0]
type AgentEditor = Parameters<Parameters<ServerContext["agent"]["transform"]>[0]>[0]
type SkillEditor = Parameters<Parameters<ServerContext["skill"]["transform"]>[0]>[0]
export type SkillInfo = Parameters<SkillEditor["add"]>[0]
export type AgentInfo = NonNullable<ReturnType<AgentEditor["get"]>>

declare const sessionHook: ServerContext["session"]["hook"]
export type SessionHookName = Parameters<typeof sessionHook>[0]
type SessionHookCallback<Name extends SessionHookName> = Parameters<typeof sessionHook<Name>>[1]
export type SessionHookInput<Name extends SessionHookName> = Parameters<SessionHookCallback<Name>>[0]

type SessionGetInput = Parameters<ServerContext["session"]["get"]>[0]
type SessionSyntheticInput = Parameters<ServerContext["session"]["synthetic"]>[0]
type SessionPromptInput = Parameters<ServerContext["session"]["prompt"]>[0]
type SessionUpdateInput = Parameters<ServerContext["session"]["update"]>[0]
type SessionInterruptInput = Parameters<ServerContext["session"]["interrupt"]>[0]
type SessionWaitInput = Parameters<ServerContext["session"]["wait"]>[0]
type SessionCreateInput = NonNullable<Parameters<ServerContext["session"]["create"]>[0]>
type SessionRemoveInput = Parameters<ServerContext["session"]["remove"]>[0]
export type SessionGenerateInput = Parameters<ServerContext["session"]["generate"]>[0]
export type SessionGenerateResult = Awaited<ReturnType<ServerContext["session"]["generate"]>>
type SessionCompactInput = Parameters<ServerContext["session"]["compact"]>[0]
type SessionCompactResult = Awaited<ReturnType<ServerContext["session"]["compact"]>>
type ModelList = Awaited<ReturnType<ServerContext["model"]["list"]>>
type SessionContextInput = Parameters<ServerContext["session"]["context"]>[0]
export type SessionInfo = Awaited<ReturnType<ServerContext["session"]["get"]>>
export type SessionMessages = Awaited<ReturnType<ServerContext["session"]["context"]>>
type SyntheticResult = Awaited<ReturnType<ServerContext["session"]["synthetic"]>>
type PromptResult = Awaited<ReturnType<ServerContext["session"]["prompt"]>>
type EventSubscribeOptions = Parameters<ServerContext["event"]["subscribe"]>[0]
type StorageScanOptions = Parameters<ServerContext["storage"]["scan"]>[0]
type StorageValue = Parameters<ServerContext["storage"]["set"]>[1]
type EventOf<Subscribe> = Subscribe extends (...args: never[]) => AsyncIterable<infer E> ? E : never
export type ServerEvent = EventOf<ServerContext["event"]["subscribe"]>
export type PermissionEvaluation = Parameters<Parameters<ServerContext["permission"]["hook"]>[1]>[0]

export type FakeServerContext = {
  readonly tool: ServerContext["tool"]
  readonly session: Pick<ServerContext["session"], "hook" | "get" | "list" | "context" | "synthetic" | "prompt" | "update" | "interrupt" | "wait" | "create" | "remove" | "generate" | "compact">
  readonly model: Pick<ServerContext["model"], "list">
  readonly storage: ServerContext["storage"]
  readonly event: ServerContext["event"]
  readonly rpc: Pick<ServerContext["rpc"], "register">
  readonly command: Pick<ServerContext["command"], "transform" | "reload">
  readonly plugin: ServerContext["plugin"]
  readonly agent: Pick<ServerContext["agent"], "transform" | "list">
  readonly skill: Pick<ServerContext["skill"], "transform" | "list">
  readonly permission: Pick<ServerContext["permission"], "assert" | "hook">
  readonly location: { readonly directory: string; readonly project: { readonly directory: string } }
  readonly experimental: { readonly push: Pick<ServerContext["experimental"]["push"], "hook"> }
}

/** Operations a test may make fail. */
export type FailableOperation =
  | "storage.get"
  | "storage.set"
  | "storage.remove"
  | "storage.scan"
  | "session.get"
  | "session.context"
  | "session.synthetic"
  | "session.prompt"
  | "session.update"
  | "session.interrupt"
  | "rpc.emit"

export interface FakeClock {
  now(): number
  /** Moves time forward, running every due timer in order, then lets pending promise continuations settle. */
  advance(ms: number): Promise<void>
  setTimeout(callback: () => void, ms: number): number
  clearTimeout(id: number): void
  pendingTimers(): number
}

export interface RecordedRpcEmit {
  readonly definition: Rpc.PortableDefinition
  readonly args: readonly unknown[]
}

type RpcHandler = (input: unknown, context: unknown) => Promise<unknown>

export interface FakeServerHarness {
  readonly context: FakeServerContext
  readonly clock: FakeClock
  /** Tools added through `tool.transform`, in registration order. */
  tools(): readonly ToolInfo[]
  commands(): readonly CommandDefinition[]
  /** Agents after every `agent.transform`; starts with opencode 2.5.1's built-in explore agent. */
  agents(): ReadonlyMap<string, AgentInfo>
  /** Skills added through `skill.transform`, in registration order. */
  skills(): readonly SkillInfo[]
  hooks(name: SessionHookName): number
  /** Runs every callback registered for the hook; the input object is shared so tests can read mutations. */
  fire<Name extends SessionHookName>(name: Name, input: SessionHookInput<Name>): Promise<void>
  fireTool<Name extends keyof ToolHooks>(name: Name, input: ToolHooks[Name]): Promise<void>
  /** Runs every `experimental.push` `send` hook on `event`, as opencode does before it sends a phone notification. */
  firePush(event: PushSend): Promise<PushSend>
  /** Runs every `permission.evaluate` hook on a copy of `event`, as opencode does after its own rules, and returns it. */
  evaluate(event: PermissionEvaluation): Promise<PermissionEvaluation>
  /** Storage content, for assertions. */
  readonly store: Map<string, StorageValue>
  setSession(sessionID: string, session: SessionInfo): void
  /** Stores a partial session record carrying only `id` and `tokens`, for code that reads token usage. */
  setSessionTokens(sessionID: string, tokens: SessionInfo["tokens"]): void
  setMessages(sessionID: string, messages: SessionMessages): void
  readonly synthetic: SessionSyntheticInput[]
  readonly prompts: SessionPromptInput[]
  readonly updates: SessionUpdateInput[]
  readonly interrupts: SessionInterruptInput[]
  readonly waits: SessionWaitInput[]
  readonly creates: SessionCreateInput[]
  readonly removes: SessionRemoveInput[]
  readonly generates: SessionGenerateInput[]
  readonly compacts: SessionCompactInput[]
  /** `session.generate`의 답을 테스트가 정한다. 기본은 빈 텍스트이다. */
  setGenerate(generate: (input: SessionGenerateInput) => Promise<SessionGenerateResult>): void
  /** `session.wait`가 끝나는 시점을 테스트가 정한다. 기본은 바로 끝남이다. */
  setWait(wait: (input: SessionWaitInput) => Promise<void>): void
  setModels(models: ModelList["data"]): void
  readonly rpcDefinitions: Rpc.PortableDefinition[]
  readonly rpcEmits: RecordedRpcEmit[]
  /** Invokes a handler registered with `rpc.register` by its method name. */
  callRpc(method: string, input: unknown): Promise<unknown>
  /** Delivers an event to every active `event.subscribe` iterator that accepts it. */
  emit(event: ServerEvent): void
  /** Waits until each accepting iterator has requested the next event. */
  deliver(event: ServerEvent): Promise<void>
  /** Fails the next `times` calls of an operation with `error`. */
  failNext(operation: FailableOperation, error?: Error, times?: number): void
  /** Fails every call of an operation until `clearFailures`. */
  failAlways(operation: FailableOperation, error?: Error): void
  clearFailures(): void
}

export interface FakeServerOptions {
  readonly startTime?: number
  readonly plugins?: Awaited<ReturnType<ServerContext["plugin"]["list"]>>
  readonly directory?: string
}

/** opencode 2.5.1's explore agent as `opencode.agent` leaves it (core/src/plugin/agent.ts). */
export function builtinExplore(): AgentInfo {
  return {
    id: "explore",
    name: "Explore",
    description: "Fast agent specialized for exploring codebases.",
    system: "You are a file search specialist.",
    mode: "subagent",
    permissions: [
      { action: "*", resource: "*", effect: "deny" },
      { action: "shell", resource: "*", effect: "allow" },
      { action: "grep", resource: "*", effect: "allow" },
      { action: "glob", resource: "*", effect: "allow" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "subagent", resource: "*", effect: "deny" },
    ],
  } as unknown as AgentInfo
}

interface Timer {
  readonly id: number
  readonly at: number
  readonly order: number
  readonly callback: () => void
}

export function createFakeClock(startTime = 0): FakeClock {
  let current = startTime
  let nextId = 1
  const timers = new Map<number, Timer>()
  const settle = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }
  return {
    now: () => current,
    setTimeout(callback, ms) {
      const id = nextId++
      timers.set(id, { id, at: current + ms, order: id, callback })
      return id
    },
    clearTimeout: (id) => void timers.delete(id),
    pendingTimers: () => timers.size,
    async advance(ms) {
      const target = current + ms
      for (;;) {
        const due = [...timers.values()]
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.order - b.order)[0]
        if (!due) break
        timers.delete(due.id)
        current = due.at
        due.callback()
        await settle()
      }
      current = target
      await settle()
    },
  }
}

export function createFakeServerContext(options: FakeServerOptions = {}): FakeServerHarness {
  const clock = createFakeClock(options.startTime)
  const store = new Map<string, StorageValue>()
  const sessions = new Map<string, SessionInfo>()
  const messages = new Map<string, SessionMessages>()
  const synthetic: SessionSyntheticInput[] = []
  const prompts: SessionPromptInput[] = []
  const updates: SessionUpdateInput[] = []
  const interrupts: SessionInterruptInput[] = []
  const waits: SessionWaitInput[] = []
  const creates: SessionCreateInput[] = []
  const removes: SessionRemoveInput[] = []
  const generates: SessionGenerateInput[] = []
  const compacts: SessionCompactInput[] = []
  // 세션마다 기다리는 압축 항목의 ID이다. 그 항목이 시작되거나 취소되면 지운다.
  const pendingCompactions = new Map<string, string>()
  let compactionItems = 0
  const settleCompaction = (event: ServerEvent) => {
    const data = (event as { data?: { sessionID?: string; inputID?: string; inboxID?: string } }).data
    if (!data?.sessionID) return
    const settled = event.type === "session.compaction.started" ? data.inputID : event.type === "session.inbox.cancelled" ? data.inboxID : undefined
    if (settled !== undefined && pendingCompactions.get(data.sessionID) === settled) pendingCompactions.delete(data.sessionID)
  }
  let waitFor = async (_input: SessionWaitInput) => {}
  // opencode 2.5.1 `session.generate`의 답 모양이다(실측: `{ text, tokens: { input, output, reasoning, cache: { read, write } }, cost }`).
  let generateWith = async (_input: SessionGenerateInput): Promise<SessionGenerateResult> =>
    ({ text: "", tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0 }) as SessionGenerateResult
  let models: ModelList["data"] = []
  const tools = new Map<string, ToolInfo>()
  const commands: CommandDefinition[] = []
  const hooks = new Map<string, Array<(input: never) => Promise<void> | void>>()
  const toolHooks = new Map<keyof ToolHooks, Array<(input: never) => Promise<void> | void>>()
  const pushHooks: Array<(input: PushSend) => Promise<void> | void> = []
  const rpcDefinitions: Rpc.PortableDefinition[] = []
  const rpcEmits: RecordedRpcEmit[] = []
  const rpcHandlers = new Map<string, RpcHandler>()
  const subscribers = new Set<{
    readonly options: EventSubscribeOptions
    readonly push: (event: ServerEvent) => Promise<void>
  }>()
  const failOnce = new Map<FailableOperation, Error[]>()
  const failEvery = new Map<FailableOperation, Error>()

  const failure = (operation: FailableOperation): Error | undefined => {
    const queued = failOnce.get(operation)
    if (queued?.length) return queued.shift()
    return failEvery.get(operation)
  }
  const guard = async <A>(operation: FailableOperation, run: () => A): Promise<Awaited<A>> => {
    const error = failure(operation)
    if (error) throw error
    return await run()
  }

  const toolEditor: ToolEditor = {
    list: () => [...tools.values()],
    get: (id) => tools.get(id),
    namespace: () => {},
    add: (tool) => void tools.set(tool.name, { ...tool, id: tool.name }),
    update: (id, update) => {
      const tool = tools.get(id)
      if (tool) update(tool)
    },
    remove: (id) => void tools.delete(id),
  }
  const commandEditor: CommandEditor = { add: (definition) => void commands.push(definition) }
  const agents = new Map<string, AgentInfo>([["explore", builtinExplore()]])
  const agentEditor: AgentEditor = {
    list: () => [...agents.values()],
    get: (id) => agents.get(id),
    default: () => {},
    update: (id, update) => {
      const agent = agents.get(id) ?? ({ id, permissions: [] } as unknown as AgentInfo)
      agents.set(id, agent)
      update(agent)
    },
    remove: (id) => void agents.delete(id),
  }

  // opencode `core/src/state.ts`처럼 목록을 읽을 때마다 등록 순서대로 모든 transform을 새 편집기에 다시 적용한다. 등록과 dispose는
  // 목록이 바뀌었을 때만 `skill.updated`를 보낸다(`State.changes`).
  const skillTransforms: Array<(editor: SkillEditor) => void> = []
  const buildSkills = () => {
    const skills = new Map<string, SkillInfo>()
    const editor = {
      list: () => [...skills.values()],
      get: (id: string) => skills.get(id),
      add: (skill: SkillInfo) => void skills.set(skill.id, skill),
      update: () => {},
      remove: (id: string) => void skills.delete(id),
    } as unknown as SkillEditor
    for (const transform of skillTransforms) transform(editor)
    return [...skills.values()]
  }
  let publishedSkills = "[]"
  const skillsChanged = () => {
    const next = JSON.stringify(buildSkills())
    if (next === publishedSkills) return
    publishedSkills = next
    for (const subscriber of subscribers) void subscriber.push({ type: "skill.updated", data: {} } as ServerEvent)
  }

  const registration = { dispose: async () => {} }
  const evaluateHooks: Array<(input: PermissionEvaluation) => Promise<void> | void> = []

  const subscribe = ((subscribeOptions: EventSubscribeOptions) => {
    const queue: Array<{ event: ServerEvent; handled: () => void }> = []
    let wake: (() => void) | undefined
    const entry = {
      options: subscribeOptions,
      push: (event: ServerEvent) => {
        if (subscribeOptions?.types && !subscribeOptions.types.includes(event.type)) return Promise.resolve()
        const { promise, resolve } = Promise.withResolvers<void>()
        queue.push({ event, handled: resolve })
        wake?.()
        return promise
      },
    }
    subscribers.add(entry)
    // 실제 구독처럼 signal이 끝나면 사건을 더 받지 않는다. 닫은 구독이 사건을 가져가면 `deliver`가 끝나지 않는다.
    subscribeOptions?.signal?.addEventListener("abort", () => {
      subscribers.delete(entry)
      wake?.()
    }, { once: true })
    return {
      async *[Symbol.asyncIterator]() {
        try {
          while (!subscribeOptions?.signal?.aborted) {
            const next = queue.shift()
            if (next) {
              yield next.event
              next.handled()
            }
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        } finally {
          subscribers.delete(entry)
        }
      },
    }
  }) as ServerContext["event"]["subscribe"]

  const context: FakeServerContext = {
    tool: {
      transform: async (callback) => {
        callback(toolEditor)
        return registration
      },
      reload: async () => {},
      list: async () => [...tools.values()],
      hook: async (name, callback) => {
        const list = toolHooks.get(name) ?? []
        list.push(callback)
        toolHooks.set(name, list)
        return registration
      },
    },
    command: {
      transform: async (callback) => {
        callback(commandEditor)
        return registration
      },
      reload: async () => {},
    },
    session: {
      hook: async (name, callback) => {
        const list = hooks.get(name) ?? []
        list.push(callback as (input: never) => Promise<void> | void)
        hooks.set(name, list)
        return {
          dispose: async () => {
            hooks.set(name, (hooks.get(name) ?? []).filter((candidate) => candidate !== callback))
          },
        }
      },
      get: (input: SessionGetInput) =>
        guard("session.get", () => {
          const session = sessions.get(input.sessionID)
          // opencode 2.5.1 플러그인의 `session.get`은 core `Session.get`을 바로 부른다(`packages/core/src/plugin/host.ts`).
          // 없는 세션에는 core 오류 `NotFoundError`(`packages/core/src/session/error.ts`)를 낸다. 실제 서버에서 본 이 오류는
          // `Error`이고 `name`과 `_tag`가 `Session.NotFoundError`, `sessionID`가 그 id, `message`가 빈 문자열이다.
          // `SessionNotFoundError`는 HTTP 응답에만 쓰는 protocol 오류이다.
          if (!session) {
            throw Object.assign(new Error(), {
              name: "Session.NotFoundError",
              _tag: "Session.NotFoundError",
              sessionID: input.sessionID,
            })
          }
          return session
        }),
      // opencode `Session.list`의 페이지 동작이다(`packages/core/src/session.ts:440-460`, `packages/core/src/session/store.ts:160-200`).
      // `time.updated` 내림차순(같으면 id 내림차순)으로 `limit`(기본 50)개씩 돌려준다. 항목이 있는 페이지에는 `cursor.next`가 있고,
      // 빈 페이지에는 없다. 다음 페이지는 마지막 항목(anchor)보다 뒤의 항목이다. 실제 서버에서 55개 세션으로 본 모양이다(QA E54):
      // 50개 + `next`, 5개 + `next`, 0개 + `next` 없음(빈 페이지에도 `previous`·`next` 키는 있고 값이 없다). `time.updated`는
      // ms 숫자이다. 실제 cursor는 불투명 문자열이다. 여기서는 anchor의 JSON이다.
      // 디렉터리 필터는 보지 않는다(이 fake의 세션에는 위치가 없다).
      list: async (input?: { readonly cursor?: string; readonly limit?: number }) => {
        const updated = (session: SessionInfo) => (session.time as { readonly updated?: number } | undefined)?.updated ?? 0
        const anchorOf = (session: SessionInfo) => JSON.stringify({ time: updated(session), id: session.id })
        const anchor = input?.cursor === undefined ? undefined : JSON.parse(input.cursor) as { readonly time: number; readonly id: string }
        const data = [...sessions.values()]
          .sort((a, b) => updated(b) - updated(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
          .filter((session) => anchor === undefined || updated(session) < anchor.time || (updated(session) === anchor.time && session.id < anchor.id))
          .slice(0, input?.limit ?? 50)
        const last = data.at(-1)
        return { data, cursor: { previous: last === undefined ? undefined : anchorOf(data[0]!), next: last === undefined ? undefined : anchorOf(last) } } as never
      },
      context: (input: SessionContextInput) =>
        guard("session.context", () => messages.get(input.sessionID) ?? []),
      synthetic: (input: SessionSyntheticInput) =>
        guard("session.synthetic", () => {
          synthetic.push(input)
          return {} as SyntheticResult
        }),
      prompt: (input: SessionPromptInput) =>
        guard("session.prompt", () => {
          prompts.push(input)
          return {} as PromptResult
        }),
      update: (input: SessionUpdateInput) =>
        guard("session.update", () => {
          updates.push(input)
        }),
      interrupt: (input: SessionInterruptInput) =>
        guard("session.interrupt", () => {
          interrupts.push(input)
          return { interrupted: true }
        }),
      wait: async (input: SessionWaitInput) => {
        waits.push(input)
        await waitFor(input)
      },
      create: async (input?: SessionCreateInput) => {
        creates.push(input ?? {})
        const id = `ses_child${creates.length}`
        const session = {
          id,
          ...(input?.parentID ? { parentID: input.parentID } : {}),
          ...(input?.agent ? { agent: input.agent } : {}),
          ...(input?.metadata ? { metadata: input.metadata } : {}),
          // opencode는 만든 시각을 두 시각에 넣는다. 목록의 순서와 sweep의 기한 판단이 이 값을 읽는다.
          time: { created: clock.now(), updated: clock.now() },
        } as unknown as SessionInfo
        sessions.set(id, session)
        return session as never
      },
      remove: async (input: SessionRemoveInput) => {
        removes.push(input)
        sessions.delete(input.sessionID)
      },
      generate: async (input: SessionGenerateInput) => {
        generates.push(input)
        return generateWith(input)
      },
      // opencode 2.5.1 `session.compact`는 큐에 넣은 압축 항목을 돌려준다(실측: `{ id, sessionID, time, type: "compaction", payload: {}, delivery: "steer" }`).
      // 같은 세션에 기다리는 압축 항목이 있으면 새 항목을 넣지 않고 그 항목을 돌려준다(opencode `core/src/session/inbox.ts` `admitCompaction`).
      // 새 항목은 n번째 새 항목이 `msg_compact<n>`이다.
      compact: async (input: SessionCompactInput) => {
        compacts.push(input)
        const id = pendingCompactions.get(input.sessionID) ?? `msg_compact${++compactionItems}`
        pendingCompactions.set(input.sessionID, id)
        return {
          id, sessionID: input.sessionID, time: { created: clock.now() }, type: "compaction", payload: {}, delivery: "steer",
        } as unknown as SessionCompactResult
      },
    },
    model: { list: async () => ({ location: { directory: options.directory ?? "/test" }, data: models }) as ModelList },
    storage: {
      get: (key) => guard("storage.get", () => store.get(key)),
      set: (key, value) =>
        guard("storage.set", () => {
          store.set(key, value)
        }),
      remove: (key) =>
        guard("storage.remove", () => {
          store.delete(key)
        }),
      scan: (scanOptions: StorageScanOptions) =>
        guard("storage.scan", () => {
          const keys = [...store.keys()]
            .filter((key) => key.startsWith(scanOptions.prefix) && (!scanOptions.after || key > scanOptions.after))
            .sort()
          // opencode core `kv.ts`의 `KV.scan`처럼 `limit`이 없으면 100개, 많아도 1000개씩 준다.
          const limit = Number.isNaN(scanOptions.limit) ? 100 : Math.min(Math.max(Math.floor(scanOptions.limit ?? 100), 1), 1000)
          const page = keys.slice(0, limit)
          const next = page.length < keys.length ? page[page.length - 1] : undefined
          return { entries: page.map((key) => ({ key, value: store.get(key) as StorageValue })), next }
        }),
    },
    event: { subscribe },
    rpc: {
      register: async (definition, handlers) => {
        rpcDefinitions.push(definition)
        for (const [method, handler] of Object.entries(handlers)) rpcHandlers.set(method, handler as RpcHandler)
        return {
          ...registration,
          events: {
            emit: (...args) =>
              guard("rpc.emit", () => {
                rpcEmits.push({ definition, args })
              }),
          },
        }
      },
    } as FakeServerContext["rpc"],
    plugin: { list: async () => options.plugins ?? { location: { directory: "/test" }, data: [] } },
    agent: {
      transform: async (callback) => {
        callback(agentEditor)
        return registration
      },
      // opencode의 `agent.list`처럼 모든 transform 뒤의 에이전트를 돌려준다(E2E E84: `disabled` 에이전트는 목록에 없다).
      list: async () => ({ location: { directory: options.directory ?? "/test" }, data: [...agents.values()] }) as unknown as
        Awaited<ReturnType<ServerContext["agent"]["list"]>>,
    },
    skill: {
      transform: async (callback) => {
        const transform = (editor: SkillEditor) => callback(editor)
        skillTransforms.push(transform)
        skillsChanged()
        return {
          dispose: async () => {
            const index = skillTransforms.indexOf(transform)
            if (index === -1) return
            skillTransforms.splice(index, 1)
            skillsChanged()
          },
        }
      },
      list: async () => ({ location: { directory: options.directory ?? "/test" }, data: buildSkills() }) as unknown as
        Awaited<ReturnType<ServerContext["skill"]["list"]>>,
    },
    permission: {
      assert: async () => {},
      hook: async (_name, callback) => {
        evaluateHooks.push(callback)
        return registration
      },
    },
    location: { directory: options.directory ?? "/test", project: { directory: options.directory ?? "/test" } },
    experimental: {
      push: {
        hook: async (_name, callback) => {
          pushHooks.push(callback as (input: PushSend) => Promise<void> | void)
          return registration
        },
      },
    },
  }

  return {
    context,
    clock,
    store,
    synthetic,
    prompts,
    updates,
    interrupts,
    waits,
    creates,
    removes,
    generates,
    compacts,
    setGenerate: (generate) => void (generateWith = generate),
    setWait: (wait) => void (waitFor = wait),
    setModels: (list) => void (models = list),
    rpcDefinitions,
    rpcEmits,
    tools: () => [...tools.values()],
    agents: () => agents,
    skills: () => buildSkills(),
    commands: () => commands,
    hooks: (name) => hooks.get(name)?.length ?? 0,
    async fire(name, input) {
      for (const callback of hooks.get(name) ?? []) await callback(input as never)
    },
    async fireTool(name, input) {
      for (const callback of toolHooks.get(name) ?? []) await callback(input as never)
    },
    async firePush(event) {
      for (const callback of pushHooks) await callback(event)
      return event
    },
    async evaluate(event) {
      const input = { ...event }
      for (const callback of evaluateHooks) await callback(input)
      return input
    },
    setSession: (sessionID, session) => void sessions.set(sessionID, session),
    setSessionTokens: (sessionID, tokens) =>
      void sessions.set(sessionID, { ...sessions.get(sessionID), id: sessionID, tokens } as SessionInfo),
    setMessages: (sessionID, list) => void messages.set(sessionID, list),
    async callRpc(method, input) {
      const handler = rpcHandlers.get(method)
      if (!handler) throw new Error(`fake rpc method not registered: ${method}`)
      return handler(input, { signal: new AbortController().signal, error: (...args: unknown[]) => new Error(String(args)) })
    },
    emit(event) {
      settleCompaction(event)
      for (const subscriber of subscribers) void subscriber.push(event)
    },
    async deliver(event) {
      settleCompaction(event)
      await Promise.all([...subscribers].map((subscriber) => subscriber.push(event)))
    },
    failNext(operation, error = new Error(`injected failure: ${operation}`), times = 1) {
      failOnce.set(operation, [...(failOnce.get(operation) ?? []), ...Array.from({ length: times }, () => error)])
    },
    failAlways(operation, error = new Error(`injected failure: ${operation}`)) {
      failEvery.set(operation, error)
    },
    clearFailures() {
      failOnce.clear()
      failEvery.clear()
    },
  }
}

type TuiEventType = Parameters<TuiContext["data"]["on"]>[0]
type TuiEventHandler = (event: never) => void
type TuiSessionInfo = ReturnType<TuiContext["data"]["session"]["get"]>
type TuiSlotClaim = Parameters<TuiContext["ui"]["slot"]>[0]
type ToastOptions = Parameters<TuiContext["ui"]["toast"]["show"]>[0]
type RpcCall = TuiContext["client"]["rpc"]["call"]
type TuiDialog = TuiContext["ui"]["dialog"]
type TuiRoute = ReturnType<TuiContext["ui"]["router"]["current"]>

export type FakeTuiContext = {
  readonly client: { readonly rpc: Pick<TuiContext["client"]["rpc"], "call"> }
  readonly ui: Pick<TuiContext["ui"], "slot"> & {
    readonly toast: TuiContext["ui"]["toast"]
    readonly dialog: Pick<TuiDialog, "show" | "set" | "clear">
    readonly router: Pick<TuiContext["ui"]["router"], "current">
  }
  readonly data: {
    readonly on: TuiContext["data"]["on"]
    readonly session: Pick<TuiContext["data"]["session"], "get" | "root">
  }
  readonly storage: Pick<TuiContext["storage"], "memory">
  readonly keymap: Pick<TuiContext["keymap"], "layer">
  readonly theme: TuiContext["theme"]
}

export interface FakeTuiHarness {
  readonly context: FakeTuiContext
  readonly slots: TuiSlotClaim[]
  readonly disposedSlots: TuiSlotClaim[]
  readonly toasts: ToastOptions[]
  /**
   * 열려 있는 dialog이다. host처럼 새 dialog가 앞의 dialog를 대신하므로 항목은 하나까지이다. `options`는 연 뒤의
   * `ui.dialog.set` 값이다. fake는 dialog를 그리지 않는다.
   */
  readonly dialogs: Array<{ readonly render: Parameters<TuiDialog["show"]>[0]; options: Parameters<TuiDialog["set"]>[0] }>
  readonly rpcCalls: Array<Parameters<RpcCall>[0]>
  /** Result returned by `client.rpc.call`; defaults to rejecting. */
  setRpcCall(handler: (input: Parameters<RpcCall>[0]) => ReturnType<RpcCall>): void
  setSession(sessionID: string, session: NonNullable<TuiSessionInfo>): void
  /** `ui.router.current()`가 돌려주는 화면을 바꾼다. 처음 화면은 home이다. */
  navigate(route: TuiRoute): void
  /** Dispatches a host event to `data.on` subscribers of that type. */
  emit<Type extends TuiEventType>(type: Type, event: Parameters<Parameters<TuiContext["data"]["on"]>[1]>[0]): void
  listeners(type: TuiEventType): number
}

export function createFakeTuiContext(): FakeTuiHarness {
  const slots: TuiSlotClaim[] = []
  const disposedSlots: TuiSlotClaim[] = []
  const toasts: ToastOptions[] = []
  const dialogs: FakeTuiHarness["dialogs"] = []
  let route: TuiRoute = { type: "home" }
  const rpcCalls: Array<Parameters<RpcCall>[0]> = []
  const sessions = new Map<string, NonNullable<TuiSessionInfo>>()
  const listeners = new Map<string, Set<TuiEventHandler>>()
  const memory = new Map<string, unknown>()
  let rpcHandler: (input: Parameters<RpcCall>[0]) => ReturnType<RpcCall> = () =>
    Promise.reject(new Error("fake client.rpc.call not configured"))

  const context: FakeTuiContext = {
    client: {
      rpc: {
        call: (input) => {
          rpcCalls.push(input)
          return rpcHandler(input)
        },
      },
    },
    ui: {
      slot: (claim) => {
        slots.push(claim)
        return () => void disposedSlots.push(claim)
      },
      toast: { show: (options) => void toasts.push(options) },
      dialog: {
        show: (render) => void dialogs.splice(0, dialogs.length, { render, options: {} }),
        set: (options) => {
          const open = dialogs.at(-1)
          if (open) open.options = options
        },
        clear: () => void dialogs.splice(0),
      },
      router: { current: () => route },
    },
    data: {
      on: (type, handler) => {
        const set = listeners.get(type) ?? new Set()
        set.add(handler as TuiEventHandler)
        listeners.set(type, set)
        return () => void set.delete(handler as TuiEventHandler)
      },
      session: {
        get: (sessionID) => sessions.get(sessionID),
        // host의 `resolveRoot`(opencode `packages/client/src/solid/data.ts`)처럼 `parentID`를 따라 올라간다. 모르는 세션은 자신이 root이다.
        root: (sessionID) => {
          const seen = new Set([sessionID])
          let current = sessionID
          for (let parentID = sessions.get(current)?.parentID; parentID && !seen.has(parentID); parentID = sessions.get(current)?.parentID) {
            seen.add(parentID)
            current = parentID
          }
          return current
        },
      },
    },
    storage: {
      memory: (key, memoryOptions) => {
        const [state, setState] = createStore(memoryOptions.initial)
        const existing = memory.get(key) as readonly [typeof state, typeof setState] | undefined
        const [shared, setShared] = existing ?? ([state, setState] as const)
        memory.set(key, [shared, setShared])
        return [shared, (mutation) => setShared(produce(mutation))]
      },
    },
    // fake는 dialog를 그리지 않는다. 그래서 dialog의 키와 색을 읽는 코드는 실행되지 않는다.
    keymap: { layer: () => {} },
    theme: {} as TuiContext["theme"],
  }

  return {
    context,
    slots,
    disposedSlots,
    toasts,
    dialogs,
    rpcCalls,
    setRpcCall: (handler) => void (rpcHandler = handler),
    setSession: (sessionID, session) => void sessions.set(sessionID, session),
    navigate: (next) => void (route = next),
    emit: (type, event) => {
      for (const handler of listeners.get(type) ?? []) handler(event as never)
    },
    listeners: (type) => listeners.get(type)?.size ?? 0,
  }
}
