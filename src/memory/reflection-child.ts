// reflection 자식(`opencode run`)의 설정이다. senpi omo-senpi `components/memory/worker/spawn-payload.ts`의 자식 인자와
// `index.ts`의 sentinel(`SENPI_MEMORY_REFLECTION`)(oh-my-openagent ceec5ecc4b)을 opencode에 맞춘다. 연결 코드는 이 패키지의 MIT 코드이다.
// - senpi `--no-extensions`: 자식의 `OPENCODE_CONFIG_CONTENT`에 끌 플러그인을 `-<plugin id>`로 넣는다. opencode는 이 항목의
//   플러그인 setup을 실행하지 않는다(실측: `{"plugins":[]}`와 `-<경로>`는 효과가 없고 `-<id>`만 끈다).
// - senpi `--system-prompt <persona>`와 `--tools`: 자식 안의 이 플러그인이 sentinel을 보고 숨은 에이전트를 등록한다.
import { readFileSync } from "node:fs"
import type { Plugin } from "@opencode/plugin"
import type { SessionContext } from "@opencode/plugin/promise/session"

/** omo `index.ts`의 reflection 자식 sentinel이다. 이 값이 "1"이면 memory 훅과 reflection을 시작하지 않는다. */
export const MEMORY_REFLECTION_SENTINEL = "SENPI_MEMORY_REFLECTION"
/** quick 자식이 쓰는 숨은 에이전트이다. system prompt는 reflection persona이다. */
export const MEMORY_REFLECTION_AGENT = "memory-reflection"
/** 자식 안의 플러그인이 persona 파일을 찾는 환경 변수이다(senpi `--system-prompt <파일>`). */
export const MEMORY_REFLECTION_PERSONA_ENV = "OPENCODE_OMO_REFLECTION_PERSONA"
/** omo `REFLECTION_CHILD_TOOLS`(`read,grep,find,ls,edit,write,bash`)에 대응하는 opencode 도구이다. patch는 edit·write를 숨기는 모델이 쓴다. */
export const MEMORY_REFLECTION_TOOLS = ["read", "grep", "glob", "list", "edit", "write", "patch", "shell"] as const

export function isMemoryReflectionChild(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[MEMORY_REFLECTION_SENTINEL] === "1"
}

/** quick 자식(`--agent memory-reflection`)이면 persona 파일 경로이다. fork 자식은 부모 에이전트를 쓰므로 없다. */
export function reflectionPersonaPath(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const path = env[MEMORY_REFLECTION_PERSONA_ENV]
  return isMemoryReflectionChild(env) && path !== undefined && path !== "" ? path : undefined
}

/**
 * quick 자식의 이 플러그인이다. senpi quick 자식은 `--no-extensions`라 omo 기능이 하나도 없다. 그래서 이 플러그인은 숨은 에이전트와
 * 그 요청 줄이기만 등록한다. 요청에는 senpi `--system-prompt <persona>`처럼 persona만 system으로 남기고(`--no-context-files`,
 * `--no-skills`), senpi `--tools`처럼 허용한 도구만 남긴다. 권한은 두지 않는다. `--auto`가 거부하지 않은 권한을 승인한다.
 */
export async function registerReflectionChild(
  ctx: { readonly agent: Pick<Plugin.Context["agent"], "transform">; readonly session: Pick<Plugin.Context["session"], "hook"> },
  personaPath: string,
): Promise<void> {
  const persona = readFileSync(personaPath, "utf8")
  await ctx.agent.transform((editor) => {
    editor.update(MEMORY_REFLECTION_AGENT, (item) => {
      item.description = "Runs one memory reflection pass in a detached opencode run child."
      item.mode = "primary"
      item.hidden = true
      item.system = persona
    })
  })
  await ctx.session.hook("context", (event: Pick<SessionContext, "agent" | "tools" | "system">) => {
    if (event.agent !== MEMORY_REFLECTION_AGENT) return
    for (const name of Object.keys(event.tools))
      if (!(MEMORY_REFLECTION_TOOLS as readonly string[]).includes(name)) delete event.tools[name]
    event.system.splice(0, event.system.length, ...event.system.filter((part) => part.type === "text" && part.text === persona))
  })
}

/** `OPENCODE_CONFIG_CONTENT`에 `-<id>` 항목을 더한다. 이미 있는 설정 내용은 지킨다. 읽을 수 없는 내용은 바꾸지 않는다. */
export function withoutPlugins(env: NodeJS.ProcessEnv, pluginIDs: readonly string[]): NodeJS.ProcessEnv {
  if (pluginIDs.length === 0) return env
  const current = env.OPENCODE_CONFIG_CONTENT
  const parsed: unknown = current === undefined || current.trim() === "" ? {} : parseObject(current)
  if (parsed === undefined || !isRecord(parsed)) return env
  const plugins = Array.isArray(parsed.plugins) ? parsed.plugins : []
  return { ...env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...parsed, plugins: [...plugins, ...pluginIDs.map((id) => `-${id}`)] }) }
}

/** 자식에서 끌 플러그인이다. opencode 내장(`source.type === "builtin"`)과 이 플러그인은 남긴다. */
export async function otherPluginIDs(plugin: Pick<Plugin.Context["plugin"], "list">, ownID: string): Promise<string[]> {
  const { data } = await plugin.list()
  return data.flatMap((info) => (info.source.type !== "builtin" && info.id !== undefined && info.id !== ownID ? [info.id] : []))
}

function parseObject(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
