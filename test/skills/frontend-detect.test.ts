import { expect, test } from "bun:test"
import { CONTENT_STRESS_SCRIPT } from "../../skills/frontend/scripts/detect/render/renderer.ts"

// Bun.WebView의 Chrome 백엔드는 evaluate의 스크립트를 식으로 읽는다. 실측: `(() => 1)()`은 1, `(() => 1)();`은 "Unexpected token ';'".
test("frontend detect의 content stress 스크립트는 식으로 읽힌다(--reflow가 Chrome 백엔드에서 렌더된다)", () => {
  expect(() => new Function(`return (${CONTENT_STRESS_SCRIPT})`)).not.toThrow()
})
