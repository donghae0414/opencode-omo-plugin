// senpi `omo-senpi/src/components/memory/commands/doctor-checks.ts`(oh-my-openagent 4cda6c98f2)를 이식했다.
// 바꾼 점:
// - runtime 크기 검사를 별도 파일에 둔다.
import type { MemoryIdentityPaths } from "../core/identity/layout"
import {
  countRuntimePastRetention, describeRuntimeCapExcess, formatRuntimeBytes,
  measureRuntimeCapEvictableBytes, measureRuntimeSizeWithinBudget, measureUnreflectedJournalBytes,
  readLastRetentionLogEntry, readUnreflectedRetentionGate, runtimeSizeStanding,
  type RuntimePastRetention, type RuntimeRetentionPolicy, type RuntimeSize, type RuntimeStoreSize,
} from "../core/retention"
import type { DoctorCheck } from "./doctor-checks"

export interface RuntimeSizeReport {
  readonly bytes: number
  readonly sizeUnknown?: { readonly budgetMs: number; readonly at: string }
  readonly maxBytes: number
  readonly percent?: number
  readonly stores: readonly RuntimeStoreSize[]
  readonly pastRetention: RuntimePastRetention
  readonly unclassifiedJournals: number
  readonly unreflectedBytes?: number
  readonly discardUnreflectedJournals: boolean
  readonly evictableBytes?: number
  readonly suspendedSince?: string
  readonly lastCleanup?: { readonly at: string; readonly total: number }
}

export async function checkRuntimeSize(
  identityPaths: MemoryIdentityPaths,
  input: {
    readonly maxBytes: number
    readonly policy: RuntimeRetentionPolicy
    readonly now: number
    readonly reflectionEnabled: boolean
    readonly discardUnreflectedJournals: boolean
    readonly measureBudgetMs?: number
    readonly measureSignal?: AbortSignal
  },
): Promise<{ readonly check: DoctorCheck; readonly report: RuntimeSizeReport }> {
  const signal =
    input.measureSignal ??
    (input.measureBudgetMs === undefined ? undefined : AbortSignal.timeout(input.measureBudgetMs))
  const measured = await measureRuntimeSizeWithinBudget(identityPaths.runtime, {
    now: input.now,
    ...(input.measureBudgetMs === undefined ? {} : { budgetMs: input.measureBudgetMs }),
    ...(signal === undefined ? {} : { signal }),
  })
  const result = await (async () => {
    if ("sizeUnknown" in measured) return sizeUnknownResult(measured.sizeUnknown, input)
    try {
      return await measuredRuntimeSize(identityPaths, measured.size, input, signal)
    } catch (error) {
      if (signal?.aborted !== true) throw error
      return sizeUnknownResult({ budgetMs: input.measureBudgetMs ?? 0, at: new Date(input.now).toISOString() }, input)
    }
  })()
  const lastCleanup = await readLastRetentionLogEntry(identityPaths.runtime).catch(() => undefined)
  const cleanup =
    lastCleanup === undefined ? "no cleanup recorded" : `last cleanup ${lastCleanup.at} removed ${lastCleanup.total}`
  return {
    check: { ...result.check, detail: `${result.check.detail}; ${cleanup}` },
    report: lastCleanup === undefined ? result.report : { ...result.report, lastCleanup },
  }
}

function sizeUnknownResult(
  sizeUnknown: { readonly budgetMs: number; readonly at: string },
  input: { readonly maxBytes: number; readonly discardUnreflectedJournals: boolean },
): { readonly check: DoctorCheck; readonly report: RuntimeSizeReport } {
  const { budgetMs, at } = sizeUnknown
  return {
    check: {
      name: "runtime-size",
      level: "warn",
      detail: `size unknown: measurement exceeded ${budgetMs} ms on ${at}`,
    },
    report: {
      bytes: 0,
      sizeUnknown: { budgetMs, at },
      maxBytes: input.maxBytes,
      stores: [],
      pastRetention: { runs: 0, journals: 0, sidecars: 0, unclassifiedJournals: 0 },
      unclassifiedJournals: 0,
      discardUnreflectedJournals: input.discardUnreflectedJournals,
    },
  }
}

async function measuredRuntimeSize(
  identityPaths: MemoryIdentityPaths,
  size: RuntimeSize,
  input: {
    readonly maxBytes: number
    readonly policy: RuntimeRetentionPolicy
    readonly now: number
    readonly reflectionEnabled: boolean
    readonly discardUnreflectedJournals: boolean
  },
  signal: AbortSignal | undefined,
): Promise<{ readonly check: DoctorCheck; readonly report: RuntimeSizeReport }> {
  const deadline = signal === undefined ? {} : { signal }
  const pastRetention = await countRuntimePastRetention({
    paths: identityPaths,
    policy: input.policy,
    now: () => input.now,
    reflectionEnabled: input.reflectionEnabled,
    ...deadline,
  })
  const gate = input.discardUnreflectedJournals
    ? await readUnreflectedRetentionGate(identityPaths.reflection, input.reflectionEnabled)
    : undefined
  const suspendedSince = gate?.open === false ? gate.newest?.at : undefined
  const standing = runtimeSizeStanding(size.bytes, input.maxBytes)
  const overCap = input.maxBytes > 0 ? size.bytes - input.maxBytes : 0
  const unreflectedBytes =
    overCap > 0 && !input.discardUnreflectedJournals
      ? await measureUnreflectedJournalBytes({ paths: identityPaths, policy: input.policy, ...deadline })
      : undefined
  const evictableBytes =
    overCap > 0
      ? await measureRuntimeCapEvictableBytes({
          paths: identityPaths,
          policy: { ...input.policy, discardUnreflectedJournals: input.discardUnreflectedJournals },
          now: () => input.now,
          reflectionEnabled: input.reflectionEnabled,
          ...deadline,
        })
      : undefined
  const excess = describeRuntimeCapExcess({
    overCapBytes: overCap,
    evictableBytes: evictableBytes ?? 0,
    unreflectedBytes: unreflectedBytes ?? 0,
    discardUnreflectedJournals: input.discardUnreflectedJournals,
  })
  const stores = size.stores.slice(0, 3)
  const report: RuntimeSizeReport = {
    bytes: size.bytes,
    maxBytes: input.maxBytes,
    ...(standing.percent === undefined ? {} : { percent: standing.percent }),
    stores,
    pastRetention,
    unclassifiedJournals: pastRetention.unclassifiedJournals,
    ...(unreflectedBytes === undefined ? {} : { unreflectedBytes }),
    discardUnreflectedJournals: input.discardUnreflectedJournals,
    ...(evictableBytes === undefined ? {} : { evictableBytes }),
    ...(suspendedSince === undefined ? {} : { suspendedSince }),
  }
  const cap = input.maxBytes > 0 ? `${standing.percent}% of the ${formatRuntimeBytes(input.maxBytes)} cap` : "no cap"
  const largest = stores.map((store) => `${store.store} ${formatRuntimeBytes(store.bytes)}`).join(", ")
  const past = pastRetention.runs + pastRetention.journals + pastRetention.sidecars
  const detail = [
    `${formatRuntimeBytes(size.bytes)} (${cap})`,
    ...(largest === "" ? [] : [`largest: ${largest}`]),
    `past retention: ${pastRetention.runs} runs, ${pastRetention.journals} journals, ${pastRetention.sidecars} sidecars`,
    ...(pastRetention.unclassifiedJournals > 0
      ? [`${pastRetention.unclassifiedJournals} unclassified journals kept`]
      : []),
    ...(excess === undefined ? [] : [excess]),
    ...(suspendedSince === undefined
      ? []
      : [`abandoned-journal retention suspended since ${suspendedSince} (reflection is failing)`]),
    ...(standing.level === "warn" && excess === undefined
      ? [
          `the next maintenance pass evicts the oldest runtime data down to the cap${past > 0 ? " after retention frees what is past its window" : ""}`,
        ]
      : []),
    ...(standing.level === "warn" ? ["raise memory.runtime.max_bytes, or set it to 0, to keep more"] : []),
  ].join("; ")
  return { check: { name: "runtime-size", level: standing.level, detail }, report }
}
