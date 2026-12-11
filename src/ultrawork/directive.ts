// SPDX-License-Identifier: LicenseRef-SUL-1.0
// This file and the directive text it loads (skills/ultrawork/SKILL.md), unlike the rest of this package (MIT), are
// licensed under the Sustainable Use License 1.0: see LICENSES/SUL-1.0.md.
// Copyright (c) Yeongyu Kim and senpi contributors.
// Source: code-yeongyu/oh-my-openagent packages/omo-senpi/skills/ultrawork/SKILL.md and
// packages/omo-senpi/plugin/scripts/embed-directive.mjs (commit 3979885dd1).
// 수정: 지시문의 senpi 도구 이름을 opencode 도구로 바꾸었다. 바꾼 줄과 원문은 docs/senpi-parity.md의 Ultrawork 절에 있다.
// senpi의 gpt 지시문(references/gpt.md)과 모델별 선택(directive-variants.ts)은 옮기지 않았다. 모든 모델이 이 지시문을 받는다.

import { readBundledSkill } from "../skills/register.ts"

export const ULTRAWORK_SKILL = "ultrawork"

// senpi의 embed-directive.mjs처럼 frontmatter 뒤의 본문을 다듬고 줄바꿈 하나로 끝낸다.
export const ULTRAWORK_DIRECTIVE = `${readBundledSkill(ULTRAWORK_SKILL).content.trim()}\n`

export const ULTRAWORK_REMINDER =
  "<omo-ultrawork-reminder>ultrawork mode is already armed for this session - the ultrawork directive above remains binding; re-read it and continue.</omo-ultrawork-reminder>"
