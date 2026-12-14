// senpi omo-senpi `components/memory/worker/runner.test-support.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// allow: SIZE_OK — 상위 테스트의 독립된 시나리오와 동기화 도우미를 같은 파일에 둔다.
// 바꾼 점: OpenCode 옵션과 비동기 모델 포트를 쓰고, OpenCode 2.5.1 실측 모델 목록을 낸다. 주석은 한국어로 쓴다.
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { EntryRenderer } from "../../../src/memory/worker/entry-renderers"
import { GitMemoryRepo } from "../../../src/memory/core/git"
import { ReflectionReservationStore } from "../../../src/memory/core/reflection/reservation"
import { TranscriptJournal } from "../../../src/memory/core/journal/store"
import { buildIdentityPaths } from "../../../src/memory/core/identity/layout"
import { type MemoryIdentity } from "../../../src/memory/core/identity/resolve"
import { type ReservedRun } from "../../../src/memory/core/reflection/machine"
import type { PluginOptions } from "@opencode/plugin"
import { readSettings } from "../../../src/options"
import { memoryConfig } from "../../../src/memory/worker/config"
import { createModelRegistry } from "../../../src/memory/worker/model-registry"
import type { SenpiModelPort } from "../../../src/memory/worker/category/types"
import type { ResolveAndPreflightMemoryLaunch } from "../../../src/memory/worker/memory-launch-preflight"
import type { ReflectionCompletionApi } from "../../../src/memory/worker/completion"
import { SenpiSubprocessRunner } from "../../../src/memory/worker/runner"
import type { ReflectionSandbox, ReflectionSpawnArgs } from "../../../src/memory/worker/spawn"

export class CapturedCompletionApi implements ReflectionCompletionApi {
  readonly entries: Array<{ customType: string; data: unknown }> = []
  readonly renderers: Array<{
    customType: string
    renderer: EntryRenderer<unknown>
  }> = []

  appendEntry<T = unknown>(customType: string, data?: T): void {
    this.entries.push({ customType, data })
  }

  registerEntryRenderer<T>(customType: string, renderer: EntryRenderer<T>): void {
    this.renderers.push({ customType, renderer: renderer as EntryRenderer<unknown> })
  }
}

export type HarnessModel = SenpiModelPort & {
  readonly cost?: { readonly input: number; readonly cacheRead?: number; readonly output?: number }
}

export interface RunnerHarness {
  readonly root: string
  readonly identity: MemoryIdentity
  readonly journal: TranscriptJournal
  readonly store: ReflectionReservationStore
  readonly run: ReservedRun
  readonly runner: SenpiSubprocessRunner
  readonly api: CapturedCompletionApi
  readonly notifications: Array<{ message: string; level: string }>
  readonly spawnCalls: ReflectionSpawnArgs[]
  readonly preflightProbeLog: string
  reserveAgain(): Promise<ReservedRun>
}

const childFixture = join(import.meta.dir, "__fixtures__", "reflection-child.ts")

/** 모델 하나가 아니라 두 단계 category 모델 체인이 필요한 모드이다. */
function isChainMode(childMode: string): boolean {
  return childMode === "model-fallback" || childMode === "model-exhausted" || childMode === "provider-cooldown"
}

/**
 * 플러그인을 끄면 전용 모델이 보이지 않는다(#9175). `extension-provider`는 플러그인을 켜면 모델을 목록에 넣는다. `extension-provider-unreachable`은 두 목록에서 모두 모델을 뺀다.
 */
function isExtensionProviderMode(childMode: string): boolean {
  return childMode === "extension-provider" || childMode === "extension-provider-unreachable"
}

function fakeOpencodeCatalog(childMode: string, listed: readonly HarnessModel[]): string {
  const rows = (models: readonly SenpiModelPort[]) =>
    JSON.stringify(`${models.map((candidate) => `${candidate.provider}/${candidate.id}`).join("\n")}\n`)
  if (!isExtensionProviderMode(childMode)) return `process.stdout.write(${rows(listed)})`
  const core: readonly SenpiModelPort[] = [{ provider: "builtin", id: "other" }]
  const withExtensions = childMode === "extension-provider" ? [...listed, ...core] : core
  return `process.stdout.write(JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || "{}").plugins?.includes("-fixture-provider") ? ${rows(core)} : ${rows(withExtensions)})`
}
const supervisorFixture = join(import.meta.dir, "../../../src/memory/worker/memory-run-supervisor.ts")

async function reserveDream(store: ReflectionReservationStore, journal: TranscriptJournal) {
  const snapshot = await journal.captureReflectionSnapshot()
  if (!snapshot) throw new Error("expected a dream snapshot")
  return store.tryReserve({
    trigger: "dream",
    origin: "idle",
    conversationIds: ["conversation-a"],
    snapshots: [{ conversationId: "conversation-a", snapshot }],
  })
}

export async function createRunnerHarness(options: {
  readonly childMode:
    | "commit"
    | "timeout"
    | "admin"
    | "model-fallback"
    | "model-exhausted"
    | "provider-cooldown"
    | "extension-provider"
    | "extension-provider-unreachable"
    | "noop"
    | "commit-fail"
    | "commit-hang"
    | "commit-late-ok"
  /** 새 임시 디렉터리 대신 이 디렉터리에 identity를 만든다. */
  readonly root?: string
  /** step-count reflection 대신 `idle`에서 시작한 dream 실행을 예약한다. */
  readonly dream?: boolean
  readonly categoryAvailable?: boolean
  readonly config?: PluginOptions
  readonly models?: readonly HarnessModel[]
  readonly preflightModels?: readonly HarnessModel[]
  readonly deadlineMs?: number
  readonly terminationGraceMs?: number
  readonly now?: () => Date
  readonly resolveAndPreflightLaunch?: ResolveAndPreflightMemoryLaunch
  readonly sandbox?: ReflectionSandbox
  readonly resolveSessionModel?: () =>
    { readonly provider: string; readonly id: string; readonly thinking?: string } | undefined
  readonly resolveParentContextTokens?: () => number | undefined
  readonly resolveParentSessionId?: () => string | undefined
  readonly resolveParentCacheReusable?: () => boolean
}): Promise<RunnerHarness> {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "memory-reflection-worker-")))
  const identity: MemoryIdentity = {
    id: "agent-test",
    safeSlug: "agent-test",
    paths: buildIdentityPaths(root, "agent-test"),
  }
  const repo = new GitMemoryRepo({ dir: identity.paths.repo, agentId: identity.id })
  await repo.init({
    seedFiles: [
      {
        relativePath: "system/base.md",
        content: "---\ndescription: Initial memory\n---\nInitial fact.\n",
      },
    ],
  })

  const journal = new TranscriptJournal({
    journalDir: join(identity.paths.transcripts, "conversation-a"),
  })
  await journal.reconcile([
    { kind: "user", messageId: "user-1", text: "Remember the reflected fact" },
    { kind: "assistant", messageId: "assistant-1", textBlocks: ["I will remember it"] },
  ])
  let nextRun = 0
  const store = new ReflectionReservationStore({
    identity,
    config: { stepCount: 1, onCompaction: true },
    getJournal: async (conversationId) => {
      if (conversationId !== "conversation-a") throw new Error(`unknown conversation: ${conversationId}`)
      return journal
    },
    createRunId: () => `run-${++nextRun}`,
  })
  const reserved =
    options.dream === true
      ? await reserveDream(store, journal)
      : await store.evaluate("conversation-a", { kind: "settled", success: true })
  if (!reserved || reserved.status !== "active") throw new Error("expected active reflection reservation")

  const model: SenpiModelPort = { provider: "omo-mock", id: "mock-1" }
  const fallbackModels: readonly SenpiModelPort[] = [
    { provider: "extension-only", id: "primary" },
    { provider: "kimi-coding", id: "fallback" },
  ]
  const extensionModel: SenpiModelPort = { provider: "extension-only", id: "primary" }
  const models: readonly HarnessModel[] =
    options.models ??
    (isChainMode(options.childMode)
      ? fallbackModels
      : isExtensionProviderMode(options.childMode)
        ? [extensionModel]
        : [model])
  const categoryAvailable = options.categoryAvailable ?? true
  const config = options.config ?? {
    memory: { reflection: { category: "quick", timeout_minutes: 15, merge: "auto" } },
    categories: categoryAvailable
      ? {
          quick: isChainMode(options.childMode)
            ? {
                models: [
                  { model: "extension-only/primary", reasoning: "off" },
                  { model: "kimi-coding/fallback", reasoning: "minimal" },
                ],
              }
            : isExtensionProviderMode(options.childMode)
              ? { model: "extension-only/primary", variant: "off" }
              : { model: "omo-mock/mock-1", variant: "high" },
        }
      : {},
  }
  const loaded = memoryConfig(readSettings(config, (issue) => { throw new Error(issue) }))
  const registry = createModelRegistry(models.map(({ provider, id, cost }) => ({
    providerID: provider, id, modelID: id, enabled: categoryAvailable,
    limit: { context: 1_000_000, output: 32_000 },
    cost: cost === undefined ? [] : [{ input: cost.input, output: cost.output ?? 0, cache: { read: cost.cacheRead ?? 0 } }],
  })))
  const opencodeLauncher = join(root, "fake-opencode.mjs")
  const preflightProbeLog = join(root, "preflight-probes.log")
  await writeFile(
    opencodeLauncher,
    `import { appendFileSync } from "node:fs"\nif (process.argv[2] !== "models" || process.argv[3] !== "--standalone") throw new Error("expected models --standalone")\nappendFileSync(${JSON.stringify(preflightProbeLog)}, "probe\\n")\n${fakeOpencodeCatalog(options.childMode, options.preflightModels ?? models)}\n`,
    "utf8",
  )
  const api = new CapturedCompletionApi()
  const notifications: Array<{ message: string; level: string }> = []
  const spawnCalls: ReflectionSpawnArgs[] = []
  const runner = new SenpiSubprocessRunner({
    identity,
    reservation: store,
    resolveModelRegistry: async () => registry,
    resolveOtherPlugins: async () => ["fixture-provider"],
    loadConfig: () => loaded,
    cwd: root,
    deadlineMs: options.deadlineMs,
    terminationGraceMs: options.terminationGraceMs,
    now: options.now,
    supervisorPath: supervisorFixture,
    opencodeCommand: process.execPath,
    opencodePrefixArgs: [opencodeLauncher],
    resolveAndPreflightLaunch: options.resolveAndPreflightLaunch,
    ...(options.resolveSessionModel === undefined ? {} : { resolveSessionModel: async () => options.resolveSessionModel?.() }),
    ...(options.resolveParentContextTokens === undefined
      ? {}
      : { resolveParentContextTokens: async () => options.resolveParentContextTokens?.() }),
    ...(options.resolveParentSessionId === undefined
      ? {}
      : { resolveParentSessionId: async () => options.resolveParentSessionId?.() }),
    ...(options.resolveParentCacheReusable === undefined
      ? {}
      : { resolveParentCacheReusable: async () => options.resolveParentCacheReusable?.() ?? false }),
    getTranscriptState: (conversationId) => {
      if (conversationId !== "conversation-a") throw new Error(`unknown conversation: ${conversationId}`)
      return journal.getState()
    },
    liveSession: () => ({
      sessionId: "conversation-a",
      api,
      ui: { notify: (message, level) => notifications.push({ message, level }) },
    }),
    sandbox: (spawnArgs) => {
      spawnCalls.push(spawnArgs)
      const mode =
        options.childMode === "model-fallback"
          ? spawnArgs.model === "extension-only/primary"
            ? "model-not-found"
            : "commit"
          : options.childMode === "model-exhausted"
            ? spawnArgs.model === "extension-only/primary"
              ? "model-not-found"
              : "auth-missing"
            : options.childMode === "provider-cooldown"
              ? spawnArgs.model === "extension-only/primary"
                ? "provider-cooldown"
                : "commit"
              : options.childMode === "extension-provider"
                ? spawnArgs.env.OPENCODE_CONFIG_CONTENT !== undefined
                  ? "model-not-found"
                  : "commit"
                : options.childMode === "extension-provider-unreachable"
                  ? "model-not-found"
                  : options.childMode
      const prepared = {
        ...spawnArgs,
        command: process.execPath,
        args: [childFixture, mode],
      }
      return options.sandbox?.(prepared) ?? prepared
    },
  })

  return {
    root,
    identity,
    journal,
    store,
    run: reserved.run,
    runner,
    api,
    notifications,
    spawnCalls,
    preflightProbeLog,
    reserveAgain: async () => {
      const snapshot = await journal.captureReflectionSnapshot()
      if (!snapshot) throw new Error("expected another reflection snapshot")
      const next = await store.tryReserve({
        trigger: "manual",
        conversationIds: ["conversation-a"],
        snapshots: [{ conversationId: "conversation-a", snapshot }],
      })
      if (next.status !== "active") throw new Error("expected another active reservation")
      return next.run
    },
  }
}
