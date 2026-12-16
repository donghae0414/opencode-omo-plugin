// senpi omo-senpi `components/memory/memory-block-build.ts`(oh-my-openagent 3be31222a0)와 같은 일을 한다.
// 저장한 memory 블록의 키에 들어가는 빌드 ID이다. 컴파일러가 바뀌면 이전 빌드가 저장한 블록을 읽지 않는다.
// 바꾼 점: omo는 번들에 넣은 패키지 버전과 실행 중인 번들 파일의 크기·mtime을 쓴다. 원본(.ts)으로 돌면 ID가 없어 저장하지 않는다.
// 이 플러그인은 늘 .ts 원본으로 돈다. 그래서 패키지 버전과 컴파일러 디렉터리(`core/compile/*.ts`) 내용의 해시를 쓴다.
// 그 파일 하나라도 바뀌면 ID가 바뀐다. 읽지 못하면 omo의 원본 실행처럼 ID가 없다.
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export function memoryBlockBuild(): string | undefined {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const compiler = join(here, "core", "compile")
    const hash = createHash("sha256")
    for (const name of readdirSync(compiler).filter((entry) => entry.endsWith(".ts")).sort()) {
      hash.update(name).update("\0").update(readFileSync(join(compiler, name))).update("\0")
    }
    const manifest = JSON.parse(readFileSync(join(here, "..", "..", "package.json"), "utf8")) as { version?: unknown }
    if (typeof manifest.version !== "string") return undefined
    return `${manifest.version}:${hash.digest("hex").slice(0, 16)}`
  } catch {
    return undefined
  }
}
