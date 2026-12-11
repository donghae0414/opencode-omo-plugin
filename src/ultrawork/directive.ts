// SPDX-License-Identifier: LicenseRef-SUL-1.0
// 이 파일과 이 파일이 읽는 지시문 텍스트(skills/ultrawork/SKILL.md)는 이 패키지의 MIT 파일과 다르게
// Sustainable Use License 1.0을 따른다. LICENSES/SUL-1.0.md를 본다.
// Copyright (c) Yeongyu Kim and senpi contributors.
// 출처: code-yeongyu/oh-my-openagent packages/omo-senpi/skills/ultrawork/SKILL.md,
// packages/omo-senpi/plugin/scripts/embed-directive.mjs, packages/omo-senpi/src/components/todo-fanout-reminder/reminder.ts
// (커밋 3979885dd1).
// 수정: 지시문의 senpi 도구 이름을 opencode 도구로 바꾸었다. 바꾼 줄과 원문은 docs/senpi-parity.md의 Ultrawork 절에 있다.
// senpi의 gpt 지시문(references/gpt.md)과 모델별 선택(directive-variants.ts)은 옮기지 않았다. 모든 모델이 이 지시문을 받는다.

import { readBundledSkill } from "../skills/register.ts"

export const ULTRAWORK_SKILL = "ultrawork"

// senpi의 embed-directive.mjs처럼 frontmatter 뒤의 본문을 다듬고 줄바꿈 하나로 끝낸다.
export const ULTRAWORK_DIRECTIVE = `${readBundledSkill(ULTRAWORK_SKILL).content.trim()}\n`

export const ULTRAWORK_REMINDER =
  "<omo-ultrawork-reminder>ultrawork mode is already armed for this session - the ultrawork directive above remains binding; re-read it and continue.</omo-ultrawork-reminder>"

// todo fan-out 리마인더이다. 3번 줄만 바꾸었다(category -> `subagent`). 원문은 docs/senpi-parity.md의 Todo fan-out 절에 있다.
export const TODO_FANOUT_REMINDER = [
  "<system-reminder>",
  "ultrawork mode is active and this session just started its todo list. Before working any todo:",
  "1. SIZE the work: weigh the todo count, each task's scope, and the total effort.",
  "2. COMPUTE the fan-out decision: delegate to parallel subagents only when the parallelism gain beats spawn and coordination overhead - independent parts with disjoint write scopes fan out, interdependent or trivial parts do not.",
  "3. TELL the user the decision either way: which parts route to which `subagent` agents and why fan-out pays off, or why you are working directly. Never delegate silently and never grind through a fan-out-shaped task silently.",
  "4. KEEP the todo list fresh: mark start/done the instant each task transitions, append newly discovered steps the moment they surface, drop abandoned ones. A stale todo list is a defect.",
  "</system-reminder>",
].join("\n")
