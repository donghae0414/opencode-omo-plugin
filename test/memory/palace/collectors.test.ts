// omo 원본 omo-senpi `components/memory/palace/collectors.test.ts:1-13`(oh-my-openagent 12aa4f6e90)를 옮겼다.
// 바꾼 점: 플러그인 collector와 테스트 fixture를 쓴다.
import { expect, test } from "bun:test"

import * as compatibility from "../../../src/memory/palace/collectors"
import { collectCore, collectExternal } from "../../../src/memory/palace/entry-collector"
import { collectHistory } from "../../../src/memory/palace/history-collector"
import { collectReflection } from "../../../src/memory/palace/reflection-collector"

test("collectors preserves the established palace collector exports", () => {
  expect(compatibility.collectCore).toBe(collectCore)
  expect(compatibility.collectExternal).toBe(collectExternal)
  expect(compatibility.collectHistory).toBe(collectHistory)
  expect(compatibility.collectReflection).toBe(collectReflection)
})
