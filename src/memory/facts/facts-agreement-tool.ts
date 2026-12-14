// senpi omo-senpi `components/memory/facts-agreement-tool.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - senpi와 TypeBox 대신 JSON Schema와 텍스트 도구 결과를 반환한다.
// - memory-core의 실제 모듈에서 가져온다.
import { appendFile } from "../core/fs/resilient"
import { parseAgreementRecord, validateAgreementSource } from "../core/agreements/record"
import type { FactsPayload } from "../core/facts/extraction"

import type { FactsRecordTool, FactsRecordToolResult } from "./facts-record-tool"

export const FACTS_AGREEMENT_TOOL_NAME = "record_agreement"
const AGREEMENT_RECORD_LIMIT = 32
const AGREEMENT_RECORD_BYTES = 16 * 1024

const FactsAgreementParams = {
  type: "object",
  additionalProperties: false,
  required: ["action", "date", "source"],
  properties: {
    action: { anyOf: [{ const: "new", type: "string" }, { const: "reaffirm", type: "string" }] },
    id: { type: "string" },
    applies: { anyOf: [{ const: "global", type: "string" }, { const: "project", type: "string" }] },
    text: { type: "string" },
    date: { type: "string" },
    source: {
      type: "object",
      additionalProperties: false,
      required: ["sessionId", "messageId"],
      properties: {
        sessionId: { type: "string", description: "sessionId of the payload entry containing the user's correction." },
        messageId: {
          type: "string",
          description: "source_message_id of that user message, from entries, never lead context.",
        },
      },
    },
  },
} as const

export const factsAgreementContract = {
  name: FACTS_AGREEMENT_TOOL_NAME,
  description:
    "Record that the person stated a new standing agreement, or repeated a correction an existing agreement already covers.",
  parameters: FactsAgreementParams,
}

type FactsAgreementToolInput = {
  readonly extractionPath: string
  readonly knownIds: ReadonlySet<string>
  readonly payload: FactsPayload
  readonly onFailure?: (reason: string) => void
  readonly state?: { readonly cancelled: boolean }
}

export function createFactsAgreementTool(input: FactsAgreementToolInput): FactsRecordTool {
  let active = true
  let count = 0
  let bytes = 0
  const reject = (reason: string): FactsRecordToolResult => {
    input.onFailure?.(reason)
    return result(`Agreement rejected: ${reason}`, true)
  }
  return {
    ...factsAgreementContract,
    deactivate: () => {
      active = false
    },
    execute: async (params) => {
      if (!active || input.state?.cancelled === true)
        return result("Agreement rejected: the facts run is no longer active", true)
      if (count >= AGREEMENT_RECORD_LIMIT)
        return reject(`the agreement limit (${AGREEMENT_RECORD_LIMIT}) has been reached`)
      try {
        const record = parseAgreementRecord(params, count)
        validateAgreementSource(record, { ...input.payload, agreementEventVersion: 1 })
        if (record.action === "reaffirm" && !input.knownIds.has(record.id)) {
          return reject(
            `no agreement has id ${record.id}; use one of the ids in the payload's agreements, or action "new"`,
          )
        }
        const line = `${JSON.stringify(record)}\n`
        const lineBytes = Buffer.byteLength(line, "utf8")
        if (bytes + lineBytes > AGREEMENT_RECORD_BYTES)
          return reject(`the agreement byte limit (${AGREEMENT_RECORD_BYTES}) has been reached`)
        count += 1
        bytes += lineBytes
        const recordNumber = count
        await appendFile(input.extractionPath, line, "utf8")
        return result(`Agreement recorded (${recordNumber}).`, false)
      } catch (error) {
        return reject(error instanceof Error ? error.message : String(error))
      }
    },
  }
}

function result(text: string, isError: boolean): FactsRecordToolResult {
  return { text, isError }
}
