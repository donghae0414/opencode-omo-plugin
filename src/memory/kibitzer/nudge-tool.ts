// omo 원본 omo-senpi `components/memory/kibitzer/nudge-tool.ts`(oh-my-openagent 3be31222a0)를 이식했다.
// 바꾼 점: TypeBox 대신 TypeBox가 만드는 것과 같은 JSON Schema 리터럴과 명시한 매개변수 타입을 쓴다(`./tools/result.ts` 머리 주석).
// senpi `AgentToolResult` 대신 `./tools/result.ts`의 `KibitzerToolResult`를 쓴다.

import { containsSecretLikeMaterial } from "../core/sync/redact"
import type { KibitzerSidecarTool, KibitzerToolResult } from "./tools/result"
import { describeInvalidHint, type RecallNudge } from "../core/recall/gate"

export const KIBITZER_NUDGE_TOOL_NAME = "nudge"

const KIBITZER_NUDGE_DESCRIPTION =
  "Surface one stored memory to the primary agent as a read-only hint. Call it only when the memory would change what the agent does next."

export const KibitzerNudgeParams = {
  type: "object",
  required: ["path", "hint"],
  properties: {
    path: { type: "string", description: "Memory path copied exactly from the candidates input." },
    hint: {
      type: "string",
      description:
        "One factual sentence stating what the stored note records ('the note records that ...'), at most 200 characters, on a single line. It is reference the agent reads, so never address it or tell it what to do: no second person, no imperative, no judgment about whether to nudge, and never filler such as 'placeholder'.",
    },
  },
  additionalProperties: false,
} as const

export interface KibitzerNudgeArgs {
  readonly path: string
  readonly hint: string
}

export interface KibitzerNudgeToolInput {
  /** Paths offered this launch; anything else is fabricated. */
  readonly candidates: ReadonlySet<string>
  /** Paths already surfaced in this session; they never repeat. */
  readonly surfaced: ReadonlySet<string>
  /** Authoritative cap (memory.recall.max_items) for THIS run's accepted nudges. */
  readonly maxItems: number
  /** The array the runner owns: every accepted nudge is recorded here, in call order. */
  readonly accepted: RecallNudge[]
}

// The agent loop honors an inline `isError` on the returned result (senpi builtin tool convention);
// `terminate` is the loop's own early-termination hint.
export type KibitzerNudgeToolResult = KibitzerToolResult

export type KibitzerNudgeTool = KibitzerSidecarTool<KibitzerNudgeArgs>

/**
 * The kibitzer judge's ONLY output channel, as an in-process closure over the launch input: the
 * same contract the old `-e` nudge extension enforced in the spawned child, but validated against
 * the live launch state synchronously at call time so a rejected call returns an error result the
 * judge can read and correct. Hint rules come from memory-core's `describeInvalidHint`; candidate
 * and surfaced membership mirror `validateNudges`, which the parent still runs over the collected
 * set before persisting (defence in depth - duplicates, should the judge repeat a path, are
 * dropped there, not here).
 *
 * Once `accepted` reaches `maxItems` nothing more can be recorded this run, so the result carries
 * `terminate: true` and the agent loop ends the turn on the tool batch. Without it the judge has to
 * produce one more assistant message with nothing to say, and senpi's empty-assistant recovery
 * settles a second silent stop as an error (issue #7963).
 */
export function createKibitzerNudgeTool(input: KibitzerNudgeToolInput): KibitzerNudgeTool {
  return {
    name: KIBITZER_NUDGE_TOOL_NAME,
    label: "Kibitzer",
    description: KIBITZER_NUDGE_DESCRIPTION,
    parameters: KibitzerNudgeParams,
    execute: async (_toolCallId, params) => {
      const rejection = rejectNudge(params, input)
      if (rejection !== undefined) {
        return {
          content: [{ type: "text", text: `Nudge rejected: ${rejection} Correct the call once, or end the run.` }],
          details: undefined,
          isError: true,
          ...capReached(input),
        }
      }
      input.accepted.push({ path: params.path, hint: params.hint })
      const capped = capReached(input)
      return {
        content: [
          {
            type: "text",
            text:
              capped.terminate === true
                ? `Nudge recorded for ${params.path}. The maxItems limit (${input.maxItems}) is reached; the run ends here.`
                : `Nudge recorded for ${params.path}.`,
          },
        ],
        details: undefined,
        ...capped,
      }
    },
  }
}

function capReached(input: KibitzerNudgeToolInput): { readonly terminate?: true } {
  return input.accepted.length >= input.maxItems ? { terminate: true } : {}
}

function rejectNudge(params: KibitzerNudgeArgs, input: KibitzerNudgeToolInput): string | undefined {
  if (!input.candidates.has(params.path)) {
    return `"${params.path}" is not one of the offered candidates.`
  }
  if (input.surfaced.has(params.path)) {
    return `"${params.path}" was already surfaced in this session.`
  }
  if (params.path === "system/" || params.path.startsWith("system/")) {
    return `"${params.path}" is a system/ path and cannot be nudged.`
  }
  // Secret-bearing material is named first: it is the more urgent correction when a hint breaks
  // both rules at once.
  if (containsSecretLikeMaterial(params.hint)) {
    return "The hint was rejected because it contains secret-like material."
  }
  const invalidHint = describeInvalidHint(params.hint)
  if (invalidHint === "addresses-agent") {
    return "The hint addresses the agent (second person or imperative): restate what the note records as a plain observation."
  }
  if (invalidHint !== undefined) {
    return "The hint must state a memory fact in one non-empty line of at most 200 characters, not comment on whether the memory is relevant or worth nudging."
  }
  if (input.accepted.length >= input.maxItems) {
    return `The maxItems limit (${input.maxItems}) for this run has been reached.`
  }
  return undefined
}
