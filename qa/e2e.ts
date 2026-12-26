import { existsSync } from "node:fs"
import { mkdir, readFile, readdir } from "node:fs/promises"
import { userInfo } from "node:os"
import { join, resolve } from "node:path"
import { assertEvidenceSafe, createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { TodoUnavailable } from "./lib/e2e-events.ts"
import { QaHost } from "./lib/e2e-host.ts"
import { e1 } from "./scenarios/e1.ts"
import { e2 } from "./scenarios/e2.ts"
import { e3 } from "./scenarios/e3.ts"
import { e4 } from "./scenarios/e4.ts"
import { e5 } from "./scenarios/e5.ts"
import { e6 } from "./scenarios/e6.ts"
import { e7 } from "./scenarios/e7.ts"
import { e8 } from "./scenarios/e8.ts"
import { e9 } from "./scenarios/e9.ts"
import { e10 } from "./scenarios/e10.ts"
import { e11 } from "./scenarios/e11.ts"
import { e12 } from "./scenarios/e12.ts"
import { USER_EXPLORE_SYSTEM, e13 } from "./scenarios/e13.ts"
import { e14 } from "./scenarios/e14.ts"
import { E15_EXPLORE_SYSTEM, e15 } from "./scenarios/e15.ts"
import { e16 } from "./scenarios/e16.ts"
import { e17 } from "./scenarios/e17.ts"
import { e18 } from "./scenarios/e18.ts"
import { E19_BUILD_PERMISSIONS, e19 } from "./scenarios/e19.ts"
import { e20 } from "./scenarios/e20.ts"
import { e21 } from "./scenarios/e21.ts"
import { e22 } from "./scenarios/e22.ts"
import { e23 } from "./scenarios/e23.ts"
import { e24 } from "./scenarios/e24.ts"
import { e25 } from "./scenarios/e25.ts"
import { e26 } from "./scenarios/e26.ts"
import { e27, pluginWithoutChecker } from "./scenarios/e27.ts"
import { e28 } from "./scenarios/e28.ts"
import { e29 } from "./scenarios/e29.ts"
import { e30 } from "./scenarios/e30.ts"
import { e31 } from "./scenarios/e31.ts"
import { E32_AGENT, E32_AGENT_CONFIG, e32 } from "./scenarios/e32.ts"
import { E33_AGENTS, E33_OPTIONS, e33 } from "./scenarios/e33.ts"
import { E34_CONFIG, e34 } from "./scenarios/e34.ts"
import { E35_OPTIONS, e35 } from "./scenarios/e35.ts"
import { E36_OPTIONS, e36 } from "./scenarios/e36.ts"
import { e37 } from "./scenarios/e37.ts"
import { e38 } from "./scenarios/e38.ts"
import { E39_OPTIONS, e39 } from "./scenarios/e39.ts"
import { e40 } from "./scenarios/e40.ts"
import { e41 } from "./scenarios/e41.ts"
import { E42_CONFIG, e42 } from "./scenarios/e42.ts"
import { E43_OPTIONS, e43 } from "./scenarios/e43.ts"
import { E44_OPTIONS, e44 } from "./scenarios/e44.ts"
import { E45_CONFIG, E45_OPTIONS, e45 } from "./scenarios/e45.ts"
import { E46_OPTIONS, e46 } from "./scenarios/e46.ts"
import { E47_OPTIONS, e47 } from "./scenarios/e47.ts"
import { E48_OPTIONS, e48 } from "./scenarios/e48.ts"
import { E49_OPTIONS, e49 } from "./scenarios/e49.ts"
import { E50_OPTIONS, e50 } from "./scenarios/e50.ts"
import { E51_CONFIG, E51_OPTIONS, e51 } from "./scenarios/e51.ts"
import { E52_OPTIONS, e52 } from "./scenarios/e52.ts"
import { E53_OPTIONS, e53 } from "./scenarios/e53.ts"
import { E54_ENV, E54_OPTIONS, e54 } from "./scenarios/e54.ts"
import { E55_OPTIONS, e55 } from "./scenarios/e55.ts"
import { E56_OPTIONS, e56 } from "./scenarios/e56.ts"
import { E57_OPTIONS, e57 } from "./scenarios/e57.ts"
import { E58_OPTIONS, e58 } from "./scenarios/e58.ts"
import { E59_OPTIONS, e59 } from "./scenarios/e59.ts"
import { E60_OPTIONS, e60 } from "./scenarios/e60.ts"
import { E61_OPTIONS, e61 } from "./scenarios/e61.ts"
import { E62_OPTIONS, e62 } from "./scenarios/e62.ts"
import { E63_CONFIG, E63_OPTIONS, e63 } from "./scenarios/e63.ts"
import { E64_CONFIG, e64 } from "./scenarios/e64.ts"
import { e65, e66, palaceServerEnv } from "./scenarios/e65.ts"
import { E67_CONFIG, e67 } from "./scenarios/e67.ts"
import { E68_CONFIG, e68 } from "./scenarios/e68.ts"
import { E69_CONFIG, e69 } from "./scenarios/e69.ts"
import { E70_CONFIG, e70 } from "./scenarios/e70.ts"
import { E71_CONFIG, e71 } from "./scenarios/e71.ts"
import { E72_CONFIG, E73_CONFIG, e72, e73 } from "./scenarios/e72.ts"
import { E74_CONFIG, E75_CONFIG, E76_CONFIG, e74, e75, e76 } from "./scenarios/e74.ts"
import { E77_CONFIG, e77 } from "./scenarios/e77.ts"
import { E78_CONFIG, e78 } from "./scenarios/e78.ts"
import { E79_CONFIG, E81_OPTIONS, E82_CONFIG, e79, e80, e81, e82 } from "./scenarios/e79.ts"
import { E83_CONFIG, e83 } from "./scenarios/e83.ts"
import { e84 } from "./scenarios/e84.ts"
import { E85_CONFIG, e85 } from "./scenarios/e85.ts"
import { E86_CONFIG, e86 } from "./scenarios/e86.ts"
import { E87_CONFIG, e87 } from "./scenarios/e87.ts"
import { e88 } from "./scenarios/e88.ts"
import { E89_CONFIG, e89, e90 } from "./scenarios/e89.ts"
import { e91 } from "./scenarios/e91.ts"
import { e92 } from "./scenarios/e92.ts"
import { e93 } from "./scenarios/e93.ts"
import { e94 } from "./scenarios/e94.ts"
import { e95 } from "./scenarios/e95.ts"
import { e96 } from "./scenarios/e96.ts"
import { e97 } from "./scenarios/e97.ts"
import { e98 } from "./scenarios/e98.ts"
import { e99 } from "./scenarios/e99.ts"
import { e100 } from "./scenarios/e100.ts"
import { E101_CONFIG, e101 } from "./scenarios/e101.ts"
import { e102, e103, e104, e105, e106 } from "./scenarios/e102.ts"
import { e107, e108 } from "./scenarios/e107.ts"
import { e109 } from "./scenarios/e109.ts"
import { E110_CONFIG, E110_ENV, e110, e111 } from "./scenarios/e110.ts"
import { e112 } from "./scenarios/e112.ts"
import { E116_OPTIONS, E117_CONFIG, E118_OPTIONS, E121_OPTIONS, E122_OPTIONS, e113, e114, e115, e116, e117, e118, e119, e120, e121, e122, e123 } from "./scenarios/e113.ts"
import { E128_CONFIG, e124, e125, e126, e127, e128, e129 } from "./scenarios/e124.ts"
import { E130_CONFIG, e130, e131 } from "./scenarios/e130.ts"
import { e132, e133, e134 } from "./scenarios/e132.ts"
import { E135_OPTIONS, e135, e136, e137 } from "./scenarios/e135.ts"
import { e138, e139, e140, e141, e142, e143 } from "./scenarios/e138.ts"
import { e144, e145, e146, e147, e148, e150, e151 } from "./scenarios/e144.ts"
import { E155_CONFIG, e152, e153, e154, e155 } from "./scenarios/e152.ts"
import { E162_OPTIONS, e156, e157, e158, e159, e160, e161, e162 } from "./scenarios/e156.ts"
import { e163, e164, e165 } from "./scenarios/e163.ts"
import { e166, e167 } from "./scenarios/e166.ts"
import { E168_OPTIONS, E169_OPTIONS, E170_OPTIONS, E171_OPTIONS, E172_OPTIONS, E173_OPTIONS, E174_OPTIONS, e168, e169, e170, e171, e172, e173, e174 } from "./scenarios/e168.ts"
import { E178_OPTIONS, e175, e176, e177, e178, e179 } from "./scenarios/e175.ts"
import { E184_OPTIONS, E185_OPTIONS, E187_OPTIONS, e180, e181, e182, e183, e184, e185, e186, e187 } from "./scenarios/e180.ts"
import { E191_CONFIG, e188, e189, e190, e191, e192, e193 } from "./scenarios/e188.ts"
import { E198_OPTIONS, e194, e195, e196, e197, e198 } from "./scenarios/e194.ts"
import { E204_OPTIONS, E205_OPTIONS, e199, e200, e201, e202, e203, e204, e205, e206 } from "./scenarios/e199.ts"
import { e207, e208, e209 } from "./scenarios/e207.ts"
import { E210_OPTIONS, e210 } from "./scenarios/e210.ts"
import { E212_CONFIG, e211, e212 } from "./scenarios/e211.ts"
import { E213_OPTIONS, E214_OPTIONS, e213, e214, e215 } from "./scenarios/e213.ts"
import { e216, e217, e218, e219, e220, e221 } from "./scenarios/e216.ts"

const scenarios = {
  E1: e1, E2: e2, E3: e3, E4: e4, E5: e5, E6: e6, E7: e7, E8: e8, E9: e9, E10: e10, E11: e11, E12: e12, E13: e13, E14: e14, E15: e15, E16: e16, E17: e17, E18: e18, E19: e19,
  E20: e20, E21: e21, E22: e22, E23: e23, E24: e24, E25: e25, E26: e26, E27: e27, E28: e28, E29: e29,
  E30: e30, E31: e31, E32: e32, E33: e33, E34: e34, E35: e35, E36: e36, E37: e37, E38: e38, E39: e39,
  E40: e40, E41: e41, E42: e42, E43: e43, E44: e44, E45: e45, E46: e46, E47: e47, E48: e48, E49: e49, E50: e50, E51: e51, E52: e52, E53: e53, E54: e54,
  E55: e55, E56: e56, E57: e57, E58: e58, E59: e59,
  E60: e60, E61: e61, E62: e62, E63: e63, E64: e64, E65: e65, E66: e66, E67: e67, E68: e68, E69: e69, E70: e70, E71: e71, E72: e72, E73: e73, E74: e74, E75: e75, E76: e76, E77: e77, E78: e78,
  E79: e79, E80: e80, E81: e81, E82: e82, E83: e83, E84: e84, E85: e85, E86: e86, E87: e87, E88: e88, E89: e89, E90: e90, E91: e91,
  E92: e92, E93: e93, E94: e94, E95: e95, E96: e96, E97: e97, E98: e98, E99: e99, E100: e100, E101: e101,
  E102: e102, E103: e103, E104: e104, E105: e105, E106: e106, E107: e107, E108: e108,
  E109: e109, E110: e110, E111: e111, E112: e112,
  E113: e113, E114: e114, E115: e115, E116: e116, E117: e117, E118: e118, E119: e119, E120: e120, E121: e121, E122: e122, E123: e123,
  E124: e124, E125: e125, E126: e126, E127: e127, E128: e128, E129: e129,
  E130: e130, E131: e131, E132: e132, E133: e133, E134: e134,
  E135: e135, E136: e136, E137: e137,
  E138: e138, E139: e139, E140: e140, E141: e141, E142: e142, E143: e143,
  // E149는 TUI 실측이다(qa/tui-ulw-loop.ts).
  E144: e144, E145: e145, E146: e146, E147: e147, E148: e148, E150: e150, E151: e151,
  E152: e152, E153: e153, E154: e154, E155: e155,
  E156: e156, E157: e157, E158: e158, E159: e159, E160: e160, E161: e161, E162: e162,
  E163: e163, E164: e164, E165: e165,
  E166: e166, E167: e167,
  E168: e168, E169: e169, E170: e170, E171: e171, E172: e172, E173: e173, E174: e174,
  E175: e175, E176: e176, E177: e177, E178: e178, E179: e179,
  E180: e180, E181: e181, E182: e182, E183: e183, E184: e184, E185: e185, E186: e186, E187: e187,
  E188: e188, E189: e189, E190: e190, E191: e191, E192: e192, E193: e193,
  E194: e194, E195: e195, E196: e196, E197: e197, E198: e198,
  E199: e199, E200: e200, E201: e201, E202: e202, E203: e203, E204: e204, E205: e205, E206: e206,
  E207: e207, E208: e208, E209: e209,
  E210: e210,
  E211: e211, E212: e212,
  E213: e213, E214: e214, E215: e215,
  E216: e216, E217: e217, E218: e218, E219: e219, E220: e220, E221: e221,
} as const
type ID = keyof typeof scenarios
// QA_SCENARIOS=E11,E12는 일부 시나리오만 실행한다. 기본값은 opt-in 시나리오를 뺀 모든 시나리오이다.
// E45와 E51은 유료 OpenRouter 모델을 부르므로 QA_SCENARIOS에 이름이 있을 때만 실행한다.
const OPT_IN: ReadonlySet<ID> = new Set(["E45", "E51"])
// dream 시나리오는 분리된 자식 실행이나 idle 창을 기다리므로 기한을 더 길게 준다. E54는 추출 두 번, 셀 대기, goal, 재시작을 한 실행에서 한다.
// E55는 facts 추출과 `/people --ask` 자식 턴을 한 실행에서 기다린다.
// E68~E71은 큰 입력과 모델 압축을 여러 번 한다. E90은 두 세션에서 계획 세션이 승인 질문에 이를 때까지 기다린다.
const LONG: ReadonlySet<ID> = new Set(["E46", "E47", "E48", "E49", "E50", "E51", "E52", "E54", "E55", "E68", "E69", "E70", "E71", "E72", "E74", "E75", "E77", "E78", "E90", "E95", "E97", "E99", "E103", "E104", "E105", "E106", "E108", "E109", "E110", "E111", "E112", "E113", "E116", "E118", "E119", "E122", "E123", "E124", "E125", "E126", "E127", "E128", "E129", "E131", "E132", "E133", "E134", "E136", "E137", "E141", "E142", "E143", "E144", "E145", "E146", "E147", "E148", "E150", "E151", "E152", "E153", "E154", "E155", "E156", "E157", "E158", "E159", "E160", "E161", "E162", "E163", "E164", "E165", "E166", "E167", "E169", "E174", "E177", "E179", "E182", "E184", "E192", "E193", "E195", "E196", "E197", "E207", "E208", "E209", "E211", "E212", "E214"])
// E152는 실제 루프 전체(목표, 증거, 게이트 검토 자식, quality gate, goal 완료)를 모델이 한 번에 돈다. 그래서 기한을 25분으로 둔다.
// 스위트 전체 기한(30분) 안에 들도록 E152는 따로 실행한다. E163~E165는 ulw-execute 실행 전체(계획, worker, 검증, 계속 진행)를 돌므로 같다.
const VERY_LONG: ReadonlySet<ID> = new Set(["E152", "E163", "E164", "E165"])
const selected = (Object.keys(scenarios) as ID[])
  .filter(id => process.env.QA_SCENARIOS ? process.env.QA_SCENARIOS.split(",").includes(id) : !OPT_IN.has(id))
type Attempt = {
  readonly pass: boolean
  readonly reason?: string
  readonly receipt: string
  readonly unavailable: boolean
}
const suiteDir = join(".omo/evidence/e2e", new Date().toISOString().replaceAll(":", "-"))
const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const probe = resolve(import.meta.dir, "probe")
const idleGate = resolve(import.meta.dir, "idle-gate")
const shutdown = new AbortController()
const suiteSignal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(30 * 60_000)])
let secretsFound = false
let leftoverProcesses = 0
let cleanupFailed = false

function describe(error: unknown) {
  return error instanceof Error ? error.message : "unknown QA failure"
}

function scan(path: string, text: string) {
  try {
    assertEvidenceSafe(path, text)
  } catch (error) {
    secretsFound = true
    throw error
  }
}

async function save(path: string, entry: unknown) {
  const text = JSON.stringify(entry, null, 2) + "\n"
  scan(path, text)
  await writeEvidence(path, text)
}

// 실패하거나 기한을 넘긴 시도의 원인을 보도록 서버 로그 끝부분을 receipt에 담는다. 서버 로그는 `env.stop()`이 실행 루트와 함께 지운다.
// 비밀 모양의 줄은 `assertEvidenceSafe`를 지나지 못하므로 그 줄 대신 표시만 남긴다.
const SERVER_LOG_TAIL_LINES = 200
const SERVER_LOG_TAIL_CHARS = 64_000

async function serverLogTail(path: string): Promise<readonly string[]> {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text === undefined) return ["server.log was not readable"]
  return text.slice(-SERVER_LOG_TAIL_CHARS).split("\n").slice(-SERVER_LOG_TAIL_LINES).map((line) => {
    try {
      assertEvidenceSafe(path, line)
      return line
    } catch (error) {
      return `[line withheld: ${describe(error)}]`
    }
  })
}

async function attempt(id: ID, index: number, signal: AbortSignal): Promise<Attempt> {
  const receipt = join(suiteDir, `${id}-attempt-${index}.json`)
  // E27은 comment-checker 패키지가 없는 플러그인 사본을 로드한다.
  const copy = id === "E27" ? await pluginWithoutChecker(spec) : undefined
  const pluginSpec = id === "E1" || id === "E2" || id === "E3" ? { package: spec, options: { backstop: false } } : copy?.path ?? spec
  let env: Awaited<ReturnType<typeof createQaEnv>> | undefined
  let host: QaHost | undefined
  let cleanup: Awaited<ReturnType<NonNullable<typeof env>["stop"]>> | undefined
  let reason: string | undefined
  let unavailable = false
  let serverLog: readonly string[] | undefined
  let projectFiles: readonly string[] | undefined
  try {
    signal.throwIfAborted()
    const lspOff = { package: spec, options: { lsp: { enabled: false } } }
    const fanoutOff = { package: spec, options: { todo_fanout_reminder: false } }
    const categories = { package: spec, options: E33_OPTIONS }
    const memoryOff = { package: spec, options: E35_OPTIONS }
    const factsFast = { package: spec, options: E36_OPTIONS }
    const factsResend = { package: spec, options: E53_OPTIONS }
    const factsPush = { package: spec, options: E54_OPTIONS }
    const people = { package: spec, options: E55_OPTIONS }
    const peopleOff = { package: spec, options: E56_OPTIONS }
    const kibitzer = { package: spec, options: E57_OPTIONS }
    const recallCompaction = { package: spec, options: E59_OPTIONS }
    const nudgeFast = { package: spec, options: E39_OPTIONS }
    const reflectionFast = { package: spec, options: E43_OPTIONS }
    const reflectionManual = { package: spec, options: E44_OPTIONS }
    const reflectionFork = { package: spec, options: E45_OPTIONS }
    const dream = (options: Readonly<Record<string, unknown>>) => ({ package: spec, options })
    const dreamPlugin = (options: Readonly<Record<string, unknown>>) => ({ pluginSpec: dream(options), plugins: ["-opencode.goal", dream(options), probe] })
    env = await createQaEnv(
      id === "E12" ? { pluginSpec: lspOff, plugins: ["-opencode.goal", lspOff, probe] } :
      id === "E13" ? { pluginSpec, config: { agents: { explore: { system: USER_EXPLORE_SYSTEM } } } } :
      // E32는 plan 게이트를 확인할 plan-reviewer를 설정으로 바꾼다.
      id === "E32" ? { pluginSpec, config: { agents: { [E32_AGENT]: E32_AGENT_CONFIG } } } :
      // E85는 E32와 같이 OK만 답하는 plan-reviewer로 호출 정책(계약, 게이트 순서, one-shot)을 본다.
      id === "E85" ? { pluginSpec, config: E85_CONFIG } :
      // E89는 OK만 답하는 plan-consultant로 `/ulw-plan` 명령이 게이트를 여는지 본다.
      id === "E89" ? { pluginSpec, config: E89_CONFIG } :
      // E155는 E85처럼 OK만 답하는 plan-reviewer로 ulw-loop 안의 plan 게이트를 본다.
      id === "E155" ? { pluginSpec, config: E155_CONFIG } :
      // E191은 내장 typescript 서버를 끈다. 진단은 모델이 쓴 프로젝트 설정으로만 나온다.
      id === "E191" ? { pluginSpec, config: E191_CONFIG } :
      // E86은 같은 plan-reviewer에 opencode `codemode_agents` 실험 플래그를 켜서 Code Mode 재시도와 소유 확인 순서를 본다.
      // 모델 요청은 프로브로 본다.
      id === "E86" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E86_CONFIG } :
      // E94는 표시가 있는 workflow 노드 요청을 실패시키는 프로브를 로드한다. E101은 `full_codemode`를 켜서 `workflow`를 Code Mode 안에서 부른다.
      id === "E94" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      id === "E101" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E101_CONFIG } :
      // E110은 저장 그래프를 Code Mode 프로그램(`tools.shell`, `tools.read`, `tools.workflow`)으로 읽고 시작할 수 있게 `full_codemode`를 켠다.
      // E111은 같은 일을 기본 설정(`full_codemode` 없음)에서 한다. 둘 다 서버 env에 `OPENCODE_OMO_DAG_LIBRARY`와 `OMO_DAG_LIBRARY`를 둔다.
      id === "E110" ? { pluginSpec, config: E110_CONFIG, env: E110_ENV } :
      id === "E111" ? { pluginSpec, env: E110_ENV } :
      // E116은 librarian만 깊이를 넘어 허용하는 플러그인 설정, E117은 librarian을 거부하는 사용자 권한, E118은 모델별 slot 1이다.
      id === "E116" ? { pluginSpec: { package: spec, options: E116_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E116_OPTIONS }] } :
      id === "E117" ? { pluginSpec, config: E117_CONFIG } :
      // E130은 `full_codemode`를 켜서 코어 `cancel`이 등록되는 설정에서 도구 목록과 `task` 설명을 프로브로 본다. E131은 지시문과 스킬을 프로브로 본다.
      id === "E130" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E130_CONFIG } :
      // E135는 `task`를 끈 플러그인, E136·E137은 기본 플러그인이다. 세 시나리오 모두 코어 `cancel`이 등록되도록 `full_codemode`를 켠다.
      id === "E135" ? { pluginSpec: { package: spec, options: E135_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E135_OPTIONS }, probe],
        config: E130_CONFIG } :
      id === "E136" || id === "E137" ? { pluginSpec, config: E130_CONFIG } :
      // E139는 `ulw_loop`를 Code Mode `execute` 안에서 부르도록 `full_codemode`를 켠다.
      id === "E139" ? { pluginSpec, config: E130_CONFIG } :
      id === "E131" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      // E128은 E85처럼 plan-reviewer를 빠른 모델로 두고 OK만 답하게 한다.
      id === "E128" ? { pluginSpec, config: E128_CONFIG } :
      id === "E118" ? { pluginSpec: { package: spec, options: E118_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E118_OPTIONS }] } :
      // E121은 slot 1과 librarian의 깊이 허용이다(리뷰의 교착 재현 설정).
      id === "E121" ? { pluginSpec: { package: spec, options: E121_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E121_OPTIONS }] } :
      // E122는 slot 1과 `max_depth` 2이다. workflow 노드가 깊이 2의 `task` 자식을 부른다.
      id === "E122" || id === "E123" ? { pluginSpec: { package: spec, options: E122_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E122_OPTIONS }] } :
      // E87은 같은 plan-reviewer에 `full_codemode`도 켜서, 스크립트가 계획을 쓰는 동안 Code Mode 작업자의 계약이 고정되는지 본다.
      id === "E87" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E87_CONFIG } :
      // E15는 QA 기본 전역 `permission: "allow"`를 그대로 둔다. explore는 이 설정에서도 읽기 전용이어야 한다.
      id === "E15" ? { pluginSpec, config: { agents: { explore: { system: E15_EXPLORE_SYSTEM } } } } :
      // librarian도 같은 방식으로 나눈다. 읽기 전용 규칙 뒤에 전역 전체 허용 규칙을 추가하지 않는다.
      // E18은 도구 프로브 플러그인도 로드한다. 그래서 서버에 셸과 automation 도구가 있는지 확인할 수 있다.
      id === "E17" || id === "E18" ? { pluginSpec, ...(id === "E18" ? { plugins: ["-opencode.goal", pluginSpec, probe] } : {}),
        config: { permission: {}, agents: { build: { permissions: [{ action: "*", resource: "*", effect: "allow" }] } } } } :
      id === "E19" ? { pluginSpec, config: { permission: {}, agents: { build: { permissions: E19_BUILD_PERMISSIONS } } } } :
      // E20, E21, E23, E24, E25는 프로브 플러그인으로 모델 요청의 메시지를 본다. 프로브는 이 플러그인 뒤에 로드한다.
      id === "E20" || id === "E21" || id === "E23" || id === "E24" || id === "E25" || id === "E28" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      // E68은 창을 작게 덮어쓴 설정과 프로브로 플러그인 요약과 꼬리를 본다.
      id === "E68" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E68_CONFIG } :
      // E69~E71은 자동 시점, 수동 지시문, 실패와 차단을 창을 덮어쓴 설정과 프로브로 본다.
      id === "E69" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E69_CONFIG } :
      id === "E70" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E70_CONFIG } :
      id === "E71" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E71_CONFIG } :
      // E72는 복원, E73은 Code Mode의 입구 상한, E74·E75는 같은 대화의 축소 켬/끔 cache 비교, E76은 비상 가지치기이다.
      id === "E72" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E72_CONFIG } :
      id === "E73" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E73_CONFIG } :
      id === "E74" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E74_CONFIG } :
      id === "E75" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E75_CONFIG } :
      id === "E76" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E76_CONFIG } :
      // E77은 `<summary>` 블록이 없는 요약 응답이 그대로 저장되는지 본다.
      id === "E77" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E77_CONFIG } :
      // E78은 큐의 플러그인 압축을 취소한 뒤 플러그인 자동 압축이 다시 도는지 본다.
      id === "E78" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E78_CONFIG } :
      // E79·E80은 memory 쓰기 알림과 `↳ Loaded` 줄을 E34 설정과 프로브로 본다. E81은 쓰기 알림을 끈 플러그인이다. E82는 `full_codemode`의 스크립트 안 read를 본다.
      id === "E79" || id === "E80" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E79_CONFIG } :
      id === "E82" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E82_CONFIG } :
      // E83은 plan 에이전트의 목록 줄, 도구, 모델을 프로브로 본다. E17처럼 기본 권한 설정이고, plan-reviewer의 모델을 정한다.
      id === "E83" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E83_CONFIG } :
      // E84는 단계마다 `agents` 설정을 바꾸고 서버를 다시 시작해서, 목록 두 줄을 프로브로 본다.
      id === "E84" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      id === "E81" ? { pluginSpec: { package: spec, options: E81_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E81_OPTIONS }, probe], config: E79_CONFIG } :
      // E29는 fan-out 리마인더를 끈 플러그인과 프로브를 로드한다.
      id === "E29" ? { pluginSpec: fanoutOff, plugins: ["-opencode.goal", fanoutOff, probe] } :
      // E33은 category 설정을 가진 플러그인, 프로브, opencode `agents.artistry` 설정을 로드한다.
      id === "E33" ? { pluginSpec: categories, plugins: ["-opencode.goal", categories, probe], config: { agents: E33_AGENTS } } :
      // E34는 opencode 기본 권한과 프로브로 memory를 확인한다. 서버 HOME은 모든 시나리오에서 실행 루트 아래이다.
      // E40(memory guard, 영수증 알림)과 E41(일회성 identity)도 E34와 같은 권한과 프로브를 쓴다.
      id === "E34" || id === "E40" || id === "E41" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E34_CONFIG } :
      // E42는 read가 Code Mode 카탈로그에 들어가도록 opencode `full_codemode` 실험 플래그를 켠다.
      id === "E42" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E42_CONFIG } :
      // E35는 memory를 끈 플러그인과 프로브를 로드한다.
      id === "E35" ? { pluginSpec: memoryOff, plugins: ["-opencode.goal", memoryOff, probe] } :
      // E36은 facts 추출을 settle마다 돌리는 플러그인과 프로브를 로드한다.
      id === "E36" ? { pluginSpec: factsFast, plugins: ["-opencode.goal", factsFast, probe] } :
      // E53은 같은 facts 설정으로 거부된 record_fact의 재전송과 terminate를 본다.
      id === "E53" ? { pluginSpec: factsResend, plugins: ["-opencode.goal", factsResend, probe] } :
      // E54는 같은 facts 설정으로 추출 세션의 푸시와 부팅 정리를 본다. 서버는 자체 서명 인증서의 로컬 relay에 보낸다.
      id === "E54" ? { pluginSpec: factsPush, plugins: ["-opencode.goal", factsPush, probe], env: E54_ENV } :
      // E55는 settle마다 facts를 추출하고 quick 모델을 정한 플러그인과 프로브를 로드한다. E56은 같은 설정에서 people을 끈다.
      id === "E55" ? { pluginSpec: people, plugins: ["-opencode.goal", people, probe] } :
      id === "E56" ? { pluginSpec: peopleOff, plugins: ["-opencode.goal", peopleOff, probe] } :
      id === "E57" ? { pluginSpec: kibitzer, plugins: ["-opencode.goal", kibitzer, probe], config: E34_CONFIG } :
      id === "E58" ? { pluginSpec: { package: spec, options: E58_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E58_OPTIONS }, probe], config: E34_CONFIG } :
      id === "E59" ? { pluginSpec: recallCompaction, plugins: ["-opencode.goal", recallCompaction, probe], config: E34_CONFIG } :
      id === "E60" ? { pluginSpec: { package: spec, options: E60_OPTIONS } } :
      // E162는 ulw-execute 계속 진행을 끈 플러그인이다.
      id === "E162" ? { pluginSpec: { package: spec, options: E162_OPTIONS } } :
      // E168~E174는 `disabled_skills`·`enabled_skills` 옵션을 준 플러그인이다. E172는 요청을 보는 프로브도 로드한다.
      id === "E168" ? { pluginSpec: { package: spec, options: E168_OPTIONS } } :
      id === "E169" ? { pluginSpec: { package: spec, options: E169_OPTIONS } } :
      id === "E170" ? { pluginSpec: { package: spec, options: E170_OPTIONS } } :
      id === "E171" ? { pluginSpec: { package: spec, options: E171_OPTIONS } } :
      id === "E172" ? { pluginSpec: { package: spec, options: E172_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E172_OPTIONS }, probe] } :
      id === "E173" ? { pluginSpec: { package: spec, options: E173_OPTIONS } } :
      // E174는 한 서버에서 두 프로젝트 디렉터리의 숨긴 스킬 목록을 본다.
      id === "E174" ? { pluginSpec: { package: spec, options: E174_OPTIONS } } :
      // E178은 문서 스킬 4개를 `disabled_skills`로 숨긴 플러그인이다.
      id === "E178" ? { pluginSpec: { package: spec, options: E178_OPTIONS } } :
      // E181은 모델이 보낸 `skill` 입력을 보려고 프로브를 플러그인보다 먼저 로드한다. 플러그인의 `execute.before`가 입력을 바꾸기 전이다.
      // E186도 모델이 보낸 `read` 입력과 플러그인이 바꾸기 전의 결과를 보려고 같다.
      id === "E181" || id === "E186" ? { pluginSpec, plugins: ["-opencode.goal", probe, pluginSpec] } :
      // E184는 `git_master`의 접두어를 끄고 co-author를 켠 플러그인, E185는 `git-master`를 숨긴 플러그인이다.
      id === "E184" ? { pluginSpec: { package: spec, options: E184_OPTIONS } } :
      id === "E185" ? { pluginSpec: { package: spec, options: E185_OPTIONS } } :
      // E187은 co-author를 켠 플러그인이다.
      id === "E187" ? { pluginSpec: { package: spec, options: E187_OPTIONS } } :
      // E198은 frontend와 visual-qa를 `disabled_skills`로 숨긴 플러그인이다.
      id === "E198" ? { pluginSpec: { package: spec, options: E198_OPTIONS } } :
      // E199~E203, E206은 프로브 플러그인으로 스킬 포인터를 본다. E204는 `skill_pointers: false`, E205는 ulw-plan을 숨긴 플러그인이다.
      id === "E205" ? { pluginSpec: { package: spec, options: E205_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E205_OPTIONS }, probe] } :
      id === "E199" || id === "E200" || id === "E201" || id === "E202" || id === "E203" || id === "E206" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      // E207~E209는 ulw-loop idle 처리기를 QA 게이트에서 멈추는 플러그인(`qa/idle-gate/`, 실제 플러그인을 감쌈)을 로드한다.
      id === "E207" || id === "E208" || id === "E209" ? { pluginSpec: idleGate } :
      id === "E204" ? { pluginSpec: { package: spec, options: E204_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E204_OPTIONS }, probe] } :
      // E210은 README "전체 설정" 블록의 옵션(모든 키의 기본값)을 준 플러그인이다.
      id === "E210" ? { pluginSpec: { package: spec, options: E210_OPTIONS } } :
      // E212는 노드의 shell 호출 하나에 권한을 묻게 하는 규칙을 더한다.
      id === "E212" ? { pluginSpec, config: E212_CONFIG } :
      // E216은 프로브로 주 요청의 system part(규칙 블록과 opencode 지시문 경로)를 본다.
      id === "E216" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe] } :
      // E213은 agreements를 끈 facts 설정과 프로브를 로드한다. E214는 같은 모양으로 agreements를 켠 서버를 관리 서비스 모드로 켠다.
      id === "E213" ? { pluginSpec: { package: spec, options: E213_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E213_OPTIONS }, probe] } :
      id === "E214" ? { pluginSpec: { package: spec, options: E214_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E214_OPTIONS }, probe], service: true } :
      // E215은 E214와 같은 옵션과 프로브를 로드한다. 관리 서비스 모드는 쓰지 않는다.
      id === "E215" ? { pluginSpec: { package: spec, options: E214_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E214_OPTIONS }, probe] } :
      // E61은 E57 설정과 프로브로 steer를 실행 중인 자식에 넣는다. E62는 memory를 끈 플러그인이다.
      id === "E61" ? { pluginSpec: { package: spec, options: E61_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E61_OPTIONS }, probe], config: E34_CONFIG } :
      id === "E62" ? { pluginSpec: { package: spec, options: E62_OPTIONS } } :
      // E63은 recall을 켠 E57 설정, 프로브, 사용자 deny 규칙 하나를 더한 E34 권한을 쓴다. E64는 E42처럼 `full_codemode`를 켠다.
      id === "E63" ? { pluginSpec: { package: spec, options: E63_OPTIONS }, plugins: ["-opencode.goal", { package: spec, options: E63_OPTIONS }, probe], config: E63_CONFIG } :
      id === "E64" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E64_CONFIG } :
      // E65는 원격 표시가 없는 서버 환경, E66은 TMUX가 있는 서버 환경에서 `/palace`를 실행한다. 둘 다 서버 PATH에 대역 opener가 있다.
      id === "E65" || id === "E66" ? { pluginSpec, env: palaceServerEnv(id === "E66") } :
      // E67은 git이 아닌 작업 공간에 링크한 프로젝트를 보므로 모든 권한을 허용하고 프로브를 로드한다.
      id === "E67" ? { pluginSpec, plugins: ["-opencode.goal", pluginSpec, probe], config: E67_CONFIG } :
      // E39는 nudge를 2 user turn마다로 줄인 플러그인과 프로브를 로드한다.
      id === "E39" ? { pluginSpec: nudgeFast, plugins: ["-opencode.goal", nudgeFast, probe] } :
      // E43은 첫 settle에서 reflection을 예약하는(step_count 1) 플러그인과 프로브를 로드한다. quick 자식은 프로브를 끈다.
      id === "E43" ? { pluginSpec: reflectionFast, plugins: ["-opencode.goal", reflectionFast, probe] } :
      // E44는 자동 trigger를 끈(step_count 0) 플러그인과 프로브를 로드한다. reflection은 /reflect로만 시작한다.
      id === "E44" ? { pluginSpec: reflectionManual, plugins: ["-opencode.goal", reflectionManual, probe] } :
      // E45는 가격이 있는 OpenRouter 모델을 세션 모델과 quick 모델로 쓴다. reflection은 /reflect로만 시작한다.
      id === "E45" ? { pluginSpec: reflectionFork, plugins: ["-opencode.goal", reflectionFork, probe], config: E45_CONFIG } :
      // E46~E50과 E52는 dream을 시험하는 설정(자동 reflection 없음)의 플러그인과 프로브를 로드한다. E51은 E45처럼 OpenRouter 모델을 쓴다.
      id === "E46" ? dreamPlugin(E46_OPTIONS) :
      id === "E47" ? dreamPlugin(E47_OPTIONS) :
      id === "E48" ? dreamPlugin(E48_OPTIONS) :
      id === "E49" ? dreamPlugin(E49_OPTIONS) :
      id === "E50" ? dreamPlugin(E50_OPTIONS) :
      id === "E52" ? dreamPlugin(E52_OPTIONS) :
      id === "E51" ? { ...dreamPlugin(E51_OPTIONS), config: E51_CONFIG } :
      { pluginSpec, ...(id === "E7" ? { plugins: [pluginSpec] } : {}), ...(copy ? { env: copy.env } : {}) },
    )
    signal.throwIfAborted()
    host = new QaHost(env, signal)
    await scenarios[id](host)
    // 플러그인은 프로젝트 파일을 `.opencode-omo/` 아래에 둔다. 실제 omo의 `.omo/`는 읽거나 쓰지 않는다. 그래서 시나리오가 끝난 뒤
    // QA 프로젝트에 `.omo/`가 있으면 실패이다. `.opencode-omo/`의 파일 목록은 receipt에 남긴다.
    const omoFolder = join(env.work, ".omo")
    if (existsSync(omoFolder)) throw new Error(`the QA project has ${omoFolder}: ${(await readdir(omoFolder, { recursive: true })).join(", ")}`)
    projectFiles = (await readdir(join(env.work, ".opencode-omo"), { recursive: true }).catch(() => [] as string[])).sort()
  } catch (error) {
    unavailable = error instanceof TodoUnavailable
    reason = signal.aborted ? "scenario deadline exceeded or suite interrupted" : describe(error)
  } finally {
    try {
      await host?.close()
    } finally {
      try {
        if (reason !== undefined && env !== undefined) serverLog = await serverLogTail(env.serverLog)
        cleanup = await env?.stop()
      } catch (error) {
        cleanupFailed = true
        const failure = describe(error)
        leftoverProcesses += Number(/^(\d+) marked QA processes/.exec(failure)?.[1] ?? 0)
        reason = `cleanup failed: ${failure}`
      } finally {
        await copy?.remove()
      }
    }
  }
  const outcome = { pass: reason === undefined, reason, receipt, unavailable }
  try {
    await save(receipt, {
      id, attempt: index, ...outcome,
      model: "openai/gpt-6-luna", pluginSources: host?.pluginSources ?? {},
      observations: host?.observations ?? {}, transcripts: host?.transcripts ?? {},
      events: host?.streams.map(feed => feed.events) ?? [], cleanup, projectFiles,
      ...(serverLog === undefined ? {} : { serverLogTail: serverLog }),
    })
    return outcome
  } catch (error) {
    return { pass: false, receipt, unavailable, reason: describe(error) }
  }
}

async function run() {
  const results: Partial<Record<ID, { readonly pass: boolean; readonly retries: number; readonly reason?: string;
    readonly receipts: readonly string[] }>> = {}
  await mkdir(suiteDir, { recursive: true })
  // 서버 HOME은 실행 루트 아래이다. QA 프로세스의 HOME을 바꾸어 실행해도 실제 사용자 홈(passwd 항목)을 본다. 실행 전에 없던
  // `~/.opencode-omo`가 실행 뒤에 있으면 어느 시나리오가 실제 홈에 memory를 쓴 것이다.
  const realMemoryHome = join(userInfo().homedir, ".opencode-omo")
  const realMemoryHomeBefore = existsSync(realMemoryHome)
  const onSignal = () => shutdown.abort()
  process.on("SIGINT", onSignal)
  process.on("SIGTERM", onSignal)
  try {
    for (const id of selected) {
      if (suiteSignal.aborted) break
      console.log(`WORKING: todo 10 - ${id}`)
      const signal = AbortSignal.any([suiteSignal, AbortSignal.timeout(VERY_LONG.has(id) ? 1_500_000 : LONG.has(id) ? 900_000 : 300_000)])
      const first = await attempt(id, 1, signal)
      const retry = !first.pass && !first.unavailable && !signal.aborted && !secretsFound && !cleanupFailed ?
        await attempt(id, 2, signal) : undefined
      const result = retry ?? first
      results[id] = {
        pass: result.pass, retries: retry ? 1 : 0, reason: result.reason,
        receipts: retry ? [first.receipt, retry.receipt] : [first.receipt],
      }
      console.log(`${id} ${result.pass ? "PASS" : "FAIL"}`)
      if (first.unavailable || secretsFound || cleanupFailed) break
    }

    // The shared scanner retains every run's password and imported credentials after stop().
    for (const name of await readdir(suiteDir)) scan(name, await readFile(join(suiteDir, name), "utf8"))
  } catch (error) {
    if (!secretsFound) throw error
    console.error(describe(error))
  } finally {
    process.off("SIGINT", onSignal)
    process.off("SIGTERM", onSignal)
  }
  const realMemoryHomeCreated = !realMemoryHomeBefore && existsSync(realMemoryHome)
  if (realMemoryHomeCreated) console.error(`QA created the real ${realMemoryHome}; a scenario wrote memory outside its run root`)
  const summary = join(suiteDir, "summary.json")
  // Reasons rejected by the scanner never get a second chance to enter the summary.
  await save(summary, { scenarios: results, secretsFound, leftoverProcesses, cleanupFailed, realMemoryHomeBefore, realMemoryHomeCreated })
  console.log(summary)
  return !suiteSignal.aborted && !secretsFound && !cleanupFailed && !realMemoryHomeCreated &&
    selected.every(key => results[key]?.pass) ? 0 : 1
}

try {
  process.exitCode = await run()
} catch (error) { // no-excuse-ok: catch -- CLI boundary; raw receipts may contain secrets
  console.error(error instanceof Error && /^Refused /.test(error.message) ? error.message : "Could not write the E2E summary")
  process.exitCode = 1
}
