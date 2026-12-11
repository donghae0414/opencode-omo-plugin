// SPDX-License-Identifier: LicenseRef-SUL-1.0
// This file and the directive texts it loads (src/ultrawork/directives/default.md, gpt.md), unlike the rest of this
// package (MIT), are licensed under the Sustainable Use License 1.0: see LICENSES/SUL-1.0.md.
// Copyright (c) Yeongyu Kim and senpi contributors.
// Source: code-yeongyu/oh-my-openagent packages/omo-senpi/src/components/ultrawork/directive-variants.ts,
// packages/omo-senpi/skills/ultrawork/SKILL.md, references/gpt.md and
// packages/model-core/src/model-family-detectors.ts (commit 3979885dd1).
// 수정: 지시문의 senpi 도구 이름을 opencode 도구로 바꾸었다. 바꾼 줄과 원문은 docs/senpi-parity.md의 Ultrawork 절에 있다.

import { readFileSync } from "node:fs"

const load = (name: string) => readFileSync(new URL(`./directives/${name}.md`, import.meta.url), "utf8")

// default는 절차를 자세히 적은 지시문이다. gpt는 읽기, 보고, todo 관리를 시스템 프롬프트가 이미 정하는 모델용이다.
// DeepSeek V4.1 Flash도 gpt를 받는다.
export const ULTRAWORK_DIRECTIVES = { default: load("default"), gpt: load("gpt") } as const

export const ULTRAWORK_REMINDER =
  "<omo-ultrawork-reminder>ultrawork mode is already armed for this session - the ultrawork directive above remains binding; re-read it and continue.</omo-ultrawork-reminder>"

const modelName = (model: string) => (model.includes("/") ? (model.split("/").pop() ?? model) : model).toLowerCase()

export function ultraworkDirectiveFor(modelID: string): string {
  const name = modelName(modelID)
  const gpt = name.includes("gpt") || /^deepseek-(?:v4(?:[.-]1|p1)-)?flash(?:$|[-:@])/.test(name)
  return ULTRAWORK_DIRECTIVES[gpt ? "gpt" : "default"]
}
