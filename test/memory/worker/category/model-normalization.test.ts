// senpi model-core `model-normalization.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 이식하지 않은 `normalizeModelID` 사례를 제외한다.
import { describe, expect, test } from "bun:test"
import { normalizeModel } from "../../../../src/memory/worker/category/model-normalization"

describe("normalizeModel", () => {
  describe("#given undefined input", () => {
    test("#when normalizeModel is called with undefined #then returns undefined", () => {
      // 준비
      const input = undefined

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBeUndefined()
    })
  })

  describe("#given empty string", () => {
    test("#when normalizeModel is called with empty string #then returns undefined", () => {
      // 준비
      const input = ""

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBeUndefined()
    })
  })

  describe("#given whitespace-only string", () => {
    test("#when normalizeModel is called with whitespace-only string #then returns undefined", () => {
      // 준비
      const input = "   "

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBeUndefined()
    })
  })

  describe("#given valid model string", () => {
    test("#when normalizeModel is called with valid model string #then returns same string", () => {
      // 준비
      const input = "claude-3-opus"

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBe("claude-3-opus")
    })
  })

  describe("#given string with leading and trailing spaces", () => {
    test("#when normalizeModel is called with spaces #then returns trimmed string", () => {
      // 준비
      const input = "  claude-3-opus  "

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBe("claude-3-opus")
    })
  })

  describe("#given string with only spaces", () => {
    test("#when normalizeModel is called with only spaces #then returns undefined", () => {
      // 준비
      const input = "     "

      // 실행
      const result = normalizeModel(input)

      // 확인
      expect(result).toBeUndefined()
    })
  })
})
