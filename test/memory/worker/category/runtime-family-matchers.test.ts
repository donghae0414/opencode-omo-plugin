// senpi model-core `runtime-family-matchers.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 가져오는 모듈을 로컬 경로로 바꾼다.
// - 주석을 한국어로 쓴다.
// - 이식하지 않은 에이전트 모델 선택 경로를 호출하는 사례를 제외한다.
import { describe, expect, test } from "bun:test"

import { LATEST_MODEL_BY_FAMILY } from "../../../../src/memory/worker/category/latest-models"
import { newestFamilyModelOnProvider } from "../../../../src/memory/worker/category/model-family-matchers"

describe("runtime family matchers", () => {
  // 배포한 최신 ID가 해당 계열 패턴에 맞는지 검사한다. `kimiK3`는 이전 세대로 고정한 항목이다.
  test("#given each shipped latest id #when the provider lists only it #then its family matcher selects it", () => {
    for (const [family, id] of Object.entries(LATEST_MODEL_BY_FAMILY)) {
      const selected = newestFamilyModelOnProvider(id, "p", new Set([`p/${id}`]))
      expect({ family, selected }).toEqual({ family, selected: family === "kimiK3" ? null : `p/${id}` })
    }
  })

})
