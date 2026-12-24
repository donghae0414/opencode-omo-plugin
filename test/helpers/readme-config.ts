import { readFile } from "node:fs/promises"
import { join } from "node:path"

// README의 "전체 설정" 절에 있는 첫 json 블록에서 이 플러그인 항목의 `options`를 읽는다.
// test/readme-config.test.ts와 실제 서버 시나리오 E210(qa/scenarios/e210.ts)이 같은 블록을 쓴다.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export const README_PLUGIN_PACKAGE = "github:donghae0414/opencode-omo-plugin#main"

export const isJsonObject = (value: unknown): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export async function readmeFullOptions(): Promise<Record<string, Json>> {
  const readme = await readFile(join(import.meta.dir, "..", "..", "README.md"), "utf8")
  const section = readme.split(/^### 전체 설정$/m)[1]
  if (section === undefined) throw new Error("README has no '### 전체 설정' heading")
  const block = /```json\n([\s\S]*?)\n```/.exec(section)?.[1]
  if (block === undefined) throw new Error("the '전체 설정' section has no json block")
  const config: unknown = JSON.parse(block)
  const entry = isJsonObject(config) && Array.isArray(config.plugins)
    ? config.plugins.find((item) => isJsonObject(item) && item.package === README_PLUGIN_PACKAGE)
    : undefined
  if (!isJsonObject(entry) || !isJsonObject(entry.options)) throw new Error(`the block has no plugin entry for ${README_PLUGIN_PACKAGE} with options`)
  return entry.options
}
