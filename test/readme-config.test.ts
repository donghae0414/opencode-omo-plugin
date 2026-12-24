import { expect, test } from "bun:test"
import { readSettings } from "../src/options.ts"
import { isJsonObject as isObject, readmeFullOptions } from "./helpers/readme-config.ts"
import type { Json } from "./helpers/readme-config.ts"

// README의 "전체 설정" 블록이 플러그인이 실제로 읽는 옵션 키와 기본값과 같은지 본다.

/** `readSettings` 밖에서 읽는 키이다. `src/goal/continuation.ts`가 `ctx.options?.backstop === false`로 읽는다. 기본값은 true이다. */
const OUTSIDE_READER = { backstop: true } as const
/** 기본값이 없는 키이다. 값을 주면 동작이 바뀌므로 블록에 넣지 않는다. README의 표가 이 키를 설명한다. */
const NO_DEFAULT = ["enabled_skills", "keyword_detector.enabled_expansions", "task.state_dir", "memory.facts.model"]

/** 객체 안의 모든 경로(중간 객체 포함)이다. 배열은 값으로 본다. */
function paths(value: Record<string, Json>, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, item]) => {
    const path = `${prefix}${key}`
    return isObject(item) ? [path, ...paths(item, `${path}.`)] : [path]
  })
}

/** `readSettings`가 옵션에서 읽은 키의 경로를 기록한다. 객체는 Proxy로 감싸서 읽기를 본다. */
function recorded(options: Record<string, Json>) {
  const read = new Set<string>()
  const wrap = (target: Record<string, Json>, prefix: string): Record<string, Json> => new Proxy(target, {
    get(object, key, receiver) {
      const item = Reflect.get(object, key, receiver)
      if (typeof key !== "string") return item
      read.add(`${prefix}${key}`)
      return isObject(item) ? wrap(item, `${prefix}${key}.`) : item
    },
  })
  return { options: wrap(options, ""), read }
}

test("README의 전체 설정 블록은 플러그인이 읽는 모든 키를 기본값으로 담는다", async () => {
  const block = await readmeFullOptions()
  const problems: string[] = []
  const { options, read } = recorded(block)
  const fromBlock = readSettings(options, (problem) => problems.push(problem))

  // 블록의 값은 옵션이 없을 때와 같은 설정이 되고, 보고가 없다.
  expect(problems).toEqual([])
  expect(fromBlock).toEqual(readSettings({}, (problem) => problems.push(problem)))
  expect(problems).toEqual([])
  for (const [key, value] of Object.entries(OUTSIDE_READER)) expect(block[key]).toBe(value)

  // reader가 읽는 키 중 블록에 없는 키, 블록에 있는데 아무도 읽지 않는 키가 없다.
  const inBlock = new Set(paths(block))
  const known = new Set([...read, ...Object.keys(OUTSIDE_READER)])
  expect([...known].filter((path) => !inBlock.has(path) && !NO_DEFAULT.includes(path)).sort()).toEqual([])
  expect([...inBlock].filter((path) => !known.has(path)).sort()).toEqual([])
  expect(NO_DEFAULT.filter((path) => inBlock.has(path) || !read.has(path))).toEqual([])
})
