// senpi omo-senpi `components/memory/facts-record-tool.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// oh-my-openagent 4cda6c98f2까지의 수정(608ef68454)을 반영했다.
// 바꾼 점:
// - senpi와 TypeBox 대신 JSON Schema와 텍스트 도구 결과를 반환한다.
// - memory-core의 실제 모듈에서 가져온다.
import { appendFile } from "../core/fs/resilient"
import { FactsExtractionValidationError, parseFactsExtractionRecord, type FactsPayload } from "../core/facts/extraction"
import { resolveClaimReceipt, USER_QUOTE_RULE, type ConsentExchange } from "../core/provenance/claim"
import type { TranscriptEntry } from "../core/journal/entries"

export const FACTS_RECORD_TOOL_NAME = "record_fact"

const FactsRecordParams = {
  type: "object",
  additionalProperties: false,
  required: ["scope", "text", "date"],
  properties: {
    scope: { anyOf: [{ const: "person", type: "string" }, { const: "project", type: "string" }] },
    person: {
      type: "object",
      additionalProperties: false,
      description: "Only for scope person. Omit this field for scope project.",
      required: ["name", "aliases"],
      properties: { name: { type: "string" }, aliases: { type: "array", items: { type: "string" } } },
    },
    text: { type: "string" },
    date: { type: "string" },
    source: {
      anyOf: [{ const: "user", type: "string" }, { const: "agent", type: "string" }, { const: "inferred", type: "string" }],
      description:
        "Who the fact came from: user (the user said it), agent (an assistant suggestion or statement), inferred (a conclusion drawn from the conversation). Omitted means inferred.",
    },
    user_quote: { type: "string", description: USER_QUOTE_RULE },
  },
} as const

export const factsRecordContract = {
  name: FACTS_RECORD_TOOL_NAME,
  description: "Record one durable fact extracted from the supplied conversation payload.",
  parameters: FactsRecordParams,
}
export interface FactsRecordToolResult {
  readonly text: string
  readonly isError: boolean
  readonly terminate?: boolean
}

export interface FactsRecordTool {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly execute: (params: Readonly<Record<string, unknown>>) => Promise<FactsRecordToolResult>
  readonly deactivate: () => void
}

type FactsRecordToolInput = {
  readonly extractionPath: string
  /** Each user message in the payload that directly answered an assistant message; a `user` claim must quote one whole reply. */
  readonly exchanges: readonly ConsentExchange[]
  readonly maxRecords?: number
  readonly maxBytes?: number
  /** Every call counts, rejected ones too: it bounds the model's tool turns, not only the records kept. */
  readonly maxCalls?: number
  readonly onCall?: () => void
  readonly onFailure?: (reason: string) => void
  readonly state?: { readonly cancelled: boolean }
}

export function createFactsRecordTool(input: FactsRecordToolInput): FactsRecordTool {
  let active = true
  let count = 0
  let bytes = 0
  let calls = 0
  let ended = false
  // A model that resends a call the validator already refused will resend it until the deadline
  // (#10918). The second identical refusal ends the run instead; the facts recorded so far commit.
  const refused = new Set<string>()
  const reject = (reason: string): FactsRecordToolResult => {
    input.onFailure?.(reason)
    return errorResult(reason)
  }
  return {
    ...factsRecordContract,
    deactivate: () => {
      active = false
    },
    execute: async (params) => {
      if (!active || input.state?.cancelled === true) return errorResult("the facts run is no longer active")
      if (ended) return { ...errorResult("the facts run has ended; stop calling record_fact"), terminate: true }
      if (input.maxCalls !== undefined && calls >= input.maxCalls) {
        return reject(`the facts tool-call limit (${input.maxCalls}) has been reached`)
      }
      calls += 1
      input.onCall?.()
      if (input.maxRecords !== undefined && count >= input.maxRecords) {
        return reject(`the facts run limit (${input.maxRecords}) has been reached`)
      }
      try {
        const { source, user_quote: userQuote, ...fact } = params
        const receipt = resolveClaimReceipt({ source, userQuote }, input.exchanges)
        const record = parseFactsExtractionRecord({ ...fact, receipt }, count)
        const line = `${JSON.stringify(record)}\n`
        const lineBytes = Buffer.byteLength(line, "utf8")
        if (input.maxBytes !== undefined && bytes + lineBytes > input.maxBytes) {
          return reject(`the facts byte limit (${input.maxBytes}) has been reached`)
        }
        // Reserve before the asynchronous append: parallel tool calls share the same budget.
        count += 1
        bytes += lineBytes
        const recordNumber = count
        await appendFile(input.extractionPath, line, "utf8")
        return {
          text: `Fact recorded (${recordNumber}).`,
          isError: false,
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (!(error instanceof FactsExtractionValidationError)) return reject(reason)
        const call = canonicalCall(params)
        if (!refused.has(call)) {
          refused.add(call)
          return reject(`${reason}. Fix this call or skip this fact; the same call will not be accepted`)
        }
        ended = true
        return {
          ...reject(
            `${reason}. This exact call was already refused, so the facts run ends here; facts recorded so far are kept`,
          ),
          terminate: true,
        }
      }
    },
  }
}

// A user entry counts as a reply only when the entry right before it (reasoning aside) is a non-empty assistant message:
// that text is the proposal it answered. For the first user entry of a queue entry, the one before it is the queue
// entry's lead (the previous delta's last entry), so the usual "proposal, then ok in the next turn" still pairs after
// the previous queue entry was consumed. An image-only (empty) user message, a tool step or an error breaks adjacency.
export function payloadExchanges(payload: FactsPayload): ConsentExchange[] {
  return payload.entries.flatMap((entry) => {
    const exchanges: ConsentExchange[] = []
    let proposal = proposalText(entry.lead)
    for (const item of entry.entries) {
      if (item.kind === "reasoning") continue
      if (item.kind === "user" && proposal !== undefined && item.text.trim().length > 0)
        exchanges.push({ proposal, reply: item.text })
      proposal = proposalText(item)
    }
    return exchanges
  })
}

function proposalText(item: TranscriptEntry | undefined): string | undefined {
  return item?.kind === "assistant" && item.text.trim().length > 0 ? item.text : undefined
}

function errorResult(reason: string): FactsRecordToolResult {
  return {
    text: `Fact rejected: ${reason}`,
    isError: true,
  }
}

/** A call's arguments with every object's keys sorted, so a resend that only reorders keys is the same call (#10929). */
function canonicalCall(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)))
      : entry,
  )
}
