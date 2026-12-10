import { GOAL_STATUS_VALUES, type Goal, type GoalStatus } from "./types.ts"

export const MAX_OBJECTIVE_LENGTH = 4_000
// senpi's marker names the side file holding the full text; opencode keeps no copy the model could read.
export const OBJECTIVE_TRUNCATION_MARKER = "… [truncated; the full text is not kept]"
const WHITESPACE_LOOKBACK = 200

export type ValidatedObjective = {
  objective: string
  truncated: boolean
}

/**
 * Trims the objective and cuts it to MAX_OBJECTIVE_LENGTH code points, marker included; like senpi, the cut moves back
 * to the nearest whitespace within WHITESPACE_LOOKBACK so a word is not split.
 */
export function validateObjective(value: string): ValidatedObjective {
  const objective = value.trim()
  if (objective.length === 0) throw new Error("objective must not be empty")
  const codePoints = [...objective]
  if (codePoints.length <= MAX_OBJECTIVE_LENGTH) return { objective, truncated: false }
  const payloadBudget = MAX_OBJECTIVE_LENGTH - [...OBJECTIVE_TRUNCATION_MARKER].length
  const cut = nearestWhitespaceCut(codePoints, payloadBudget) ?? payloadBudget
  return { objective: `${codePoints.slice(0, cut).join("")}${OBJECTIVE_TRUNCATION_MARKER}`, truncated: true }
}

function nearestWhitespaceCut(codePoints: string[], payloadBudget: number): number | undefined {
  for (let index = payloadBudget - 1; index >= Math.max(0, payloadBudget - WHITESPACE_LOOKBACK); index -= 1) {
    if (/\s/u.test(codePoints[index] ?? "")) return index
  }
  return undefined
}

export function isGoalStatus(value: unknown): value is GoalStatus {
  return GOAL_STATUS_VALUES.some((status) => status === value)
}

/** Storage boundary: a stored value is a goal only when it carries an id and a known status. */
export function decodeGoal(value: unknown): Goal | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.id !== "string" || !isGoalStatus(record.status)) return undefined
  return value as Goal
}
