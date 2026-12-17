// omo packages/senpi-task/src/agents/builtin/index.ts (oh-my-openagent 26b30fd7af)에서 workflow 엔진이 쓰는 이름 집합만 옮겼다.
// 원본은 explore, librarian, plan-consultant, plan-reviewer 정의의 name 으로 이 집합을 만든다.
// 엔진은 이름만 쓰므로 정의(프롬프트)는 옮기지 않고 같은 이름 4개를 바로 쓴다.
export const CURATED_READONLY_AGENT_NAMES: ReadonlySet<string> = new Set([
  "explore",
  "librarian",
  "plan-consultant",
  "plan-reviewer",
])
