// omo packages/senpi-task/src/dag/__fixtures__/controlled-dag-definitions.ts (oh-my-openagent 26b30fd7af)의 시험을 opencode 세션에 맞췄다.
// Node definitions, run identities and the scripted child planner shared by the DAG end-to-end suites.
import type { DagDefinition, DagNodeInput } from "../../../../../src/workflow/engine/dag/graph"

export const parentSessionId = "session-e2e-failure-parent"
export const rootSessionId = "session-e2e-failure-root"

export function categoryNode(
  id: string,
  dependsOn: readonly string[] = [],
  overrides: {
    readonly prompt?: string
    readonly label?: string
    readonly task_summary?: string
    readonly description?: string
    readonly load_skills?: readonly string[]
  } = {},
): DagNodeInput {
  return {
    id,
    prompt: `do ${id}`,
    category: "quick",
    ...(dependsOn.length === 0 ? {} : { dependsOn }),
    ...overrides,
  }
}

export function definition(key: string, nodes: readonly DagNodeInput[]): DagDefinition {
  return { key, name: key.replaceAll("-", " "), nodes }
}
