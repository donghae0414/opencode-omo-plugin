// 이 플러그인을 로드한 실제 opencode TUI에서 `/search` 결과의 표시를 확인하고 찍는다. 모델을 부르지 않으므로 로그인이 필요 없다.
// 지난 대화는 서버의 세션 import로 넣는다(세션 10개, 세션마다 `linter`가 있는 메시지 5개와 없는 메시지 1개).
// 화면의 셀은 서버가 보낸 notice의 텍스트와 비교한다.
// - 결과 50건(`/search linter`): 터미널 크기마다 패널을 열고, 한 줄, 한 쪽, 끝으로 내리고, 닫는다. 그 다섯 화면을 찍는다.
// - 표시 규칙의 다른 가지(160x48): 결과 없음은 토스트, 결과 2건은 그 텍스트 높이의 패널, 화면에 없는 세션의 결과는 토스트이다.
// - 밝은 테마(160x48): 연 패널을 찍는다.
//   bun run qa/tui-search-panel.ts   종료 코드 0. PNG 14개와 그 셀 텍스트, 그리고 receipt.json을
//                                    .omo/evidence/tui-search-panel에 쓴다.
//                                    패널이 없는 빌드에서는 종료 코드 1이다. 그때는 결과의 첫 줄을 보인 마지막 화면을
//                                    `<크기>-open`으로 쓴다.
//   QA_PLUGIN_SPEC=<spec>            검사할 플러그인 spec(기본: 이 checkout)
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { sessionEvent } from "./lib/e2e-events.ts"
import { QaHost, check, isRecord } from "./lib/e2e-host.ts"
import type { Session } from "./lib/e2e-host.ts"
import { createQaEnv, writeEvidence } from "./lib/qa-env.ts"
import { Screen, openTui, plain, render } from "./lib/tui.ts"
import type { Env } from "./lib/tui.ts"

const RUN_CAP_MS = 300_000
const QUERY = "linter"
const RESULTS = 50
/** 답 하나에만 있는 낱말이다. 그 답은 두 세션에 있으므로 결과는 2건이다. */
const FEW = "noExplicitAny"
const NO_MATCH = "zzzznotfound"
const SIZES = [
  { name: "normal", cols: 160, rows: 48 },
  { name: "narrow", cols: 80, rows: 24 },
] as const
/** 패널의 머리 행: 제목, 빈칸, 닫는 키이다. 대화 화면의 `/search linter` 줄은 이 모양이 아니다. */
const HEAD = /\/search +esc/
/** 패널의 꼬리 행에 있는 스크롤 안내이다. */
const HINT = "scroll ↑/↓"
const KEYS = {
  up: "\x1b[A", down: "\x1b[B", j: "j", k: "k", pageUp: "\x1b[5~", pageDown: "\x1b[6~", home: "\x1b[H", end: "\x1b[F", escape: "\x1b",
} as const
// SGR 마우스 입력이다. 셀 좌표는 0부터 센다. 65는 휠을 아래로 돌린 것이고, 0은 왼쪽 버튼이다(`M`은 누름, `m`은 뗌).
const wheelDown = (x: number, y: number) => `\x1b[<65;${x + 1};${y + 1}M`
const click = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`
/** 닫은 뒤에 프롬프트에 입력하는 글자이다. 화면의 다른 곳에 없는 글자이다. */
const FOCUS_PROBE = "zqfocus"

const AREAS = ["src/tui", "src/memory", "src/goal", "src/todo", "src/loop-guard", "src/lsp", "qa/lib", "test/tui", "src/agents", "docs"] as const
/**
 * 질문과 답의 쌍이다. 모든 텍스트에 `linter`가 있다. 짧은 줄, 여러 행으로 줄바꿈하는 줄, 한국어 줄, 끊을 곳이 없는 긴 경로,
 * 그리고 대화 자체에 `**`가 있는 줄을 같이 둔다.
 */
const EXCHANGES: ReadonlyArray<readonly [(area: string) => string, (area: string) => string]> = [
  [(area) => `how do I run the linter on ${area} before committing`,
    (area) => `Run bun run lint ${area} from the repository root. The linter reads biome.json, and the pre-commit hook runs it again on every staged file.`],
  [(area) => `커밋 전에 ${area}에서 linter를 실행하는 방법을 알려줘`,
    (area) => `저장소 루트에서 bun run lint ${area}를 실행한다. linter 설정은 biome.json에 있고, pre-commit 훅이 스테이징한 파일마다 다시 실행한다.`],
  [(area) => `the linter fails on ${area}/generated/https-example-com-a-very-long-path-that-does-not-break-anywhere-0123456789abcdef0123456789abcdef.ts, what now`,
    (area) => `**Note**: add that generated file to the linter ignore list for ${area}. The rule cannot parse expressions such as 2 ** 8 in generated code.`],
  [(area) => `why does the linter report unused imports in ${area} when the type is used in a comment`,
    (area) => `The linter counts only code references, so a type that ${area} names in a comment is unused. Import it with "import type" or remove it.`],
  [(area) => `${area}의 linter 경고를 오류로 바꾸고 싶다. 어디를 고쳐야 해?`,
    (area) => `biome.json의 rules에서 해당 규칙을 "error"로 바꾼다. 그러면 ${area}의 linter 경고가 CI를 실패하게 한다.`],
  [(area) => `can the linter fix formatting in ${area} automatically`,
    (area) => `Yes. bun run lint --write ${area} lets the linter apply its safe fixes; review the diff before you commit.`],
  [(area) => `linter is slow on ${area}`,
    (area) => `The linter is slow on ${area} because it type-checks every file. Limit it to the changed files with --changed.`],
  [(area) => `CI에서 ${area}의 linter 단계가 로컬과 다른 결과를 낸다`,
    (area) => `CI와 로컬의 linter 버전이 다를 때 그렇다. ${area}에서 bun install --frozen-lockfile을 실행한 뒤 다시 확인한다.`],
  [(area) => `disable one linter rule for a single line in ${area}`,
    (area) => `Put a biome-ignore comment with the rule name and a reason on the line above. The linter then skips that line in ${area} only.`],
  [(area) => `which linter rules does ${area} turn off and why`,
    (area) => `${area} turns off two linter rules: ${FEW} for the fake host types, and useAwait for hooks that must stay async.`],
]
/** 일치하지 않는 메시지이다. 결과에 나오면 안 된다. */
const UNRELATED = "that is all for today"

const spec = process.env.QA_PLUGIN_SPEC ?? resolve(import.meta.dir, "..")
const evidence = resolve(import.meta.dir, "../.omo/evidence/tui-search-panel")

type Size = (typeof SIZES)[number]
type Tui = Awaited<ReturnType<typeof openTui>>
type Feed = Awaited<ReturnType<QaHost["events"]>>
/** 패널의 위치와 본문이다. 본문은 머리 행과 꼬리 행 사이의 행이고, 스크롤 막대의 열은 뺀다. */
type Panel = { readonly head: number; readonly left: number; readonly right: number; readonly body: readonly string[] }
/** 화면을 한 번 읽은 값이다: 셀에 반영한 바이트 수, 모든 행, 그리고 패널(있을 때). */
type View = { readonly bytes: number; readonly screen: string[]; readonly panel: Panel | undefined }

const pad = (value: number) => String(value).padStart(2, "0")

/**
 * 대화를 서버에 넣고, 대화가 없는 세션 하나를 돌려준다. 세션 정보는 그 세션의 것을 쓰고 id, 제목, 시각만 바꾼다.
 * id는 실제 id와 길이와 모양이 같다(`ses_`·`msg_` + 16진수 12자 + 글자와 숫자 14자). 그래서 결과 줄의 폭이 실제 사용 때와 같다.
 */
async function seed(env: Env, host: QaHost): Promise<Session> {
  const template = await host.createSession()
  const { info } = await host.client.experimental.session.export({ sessionID: template.sessionID }, host.options)
  const stamp = template.sessionID.slice(4, 16)
  for (const [index, area] of AREAS.entries()) {
    const created = Date.UTC(2026, 10, 2 + index, 9, 0, 0)
    const first = EXCHANGES[index]!
    const second = EXCHANGES[(index + 3) % EXCHANGES.length]!
    const other = AREAS[(index + 5) % AREAS.length]!
    const texts = [
      first[0](area), first[1](area), second[0](other), second[1](other), `thanks, the linter passes on ${area} now`, UNRELATED,
    ]
    const messages = texts.map((text, turn) => {
      const base = { id: `msg_${stamp}QaSeedS${pad(index)}Msg${pad(turn)}`, time: { created: created + turn * 90_000 } }
      // 사용자 메시지와 답이 번갈아 있다. 마지막 두 메시지는 사용자 메시지이다.
      return turn % 2 === 0 || turn === texts.length - 1
        ? { ...base, type: "user", text }
        : {
            ...base, type: "assistant", agent: "build", model: { id: "gpt-6-luna", providerID: "openai" },
            content: [{ type: "text", text }], time: { ...base.time, completed: base.time.created + 4_000 },
          }
    })
    await host.client.experimental.session.import({
      info: { ...info, id: `ses_${stamp}QaSearchSeed${pad(index)}`, title: `Linter questions: ${area}`, time: { created, updated: created } },
      messages,
      location: { directory: env.work },
    }, host.options)
  }
  return template
}

function read(screen: Screen): View {
  const rows = screen.text(screen.full)
  const head = rows.findIndex(row => HEAD.test(row))
  const foot = head === -1 ? -1 : rows.findIndex((row, y) => y > head && row.includes(HINT))
  if (foot === -1) return { bytes: screen.bytes, screen: rows, panel: undefined }
  const left = rows[head]!.search(HEAD)
  const right = left + HEAD.exec(rows[head]!)![0].length
  // 본문의 마지막 두 열은 스크롤 막대와 그 앞의 빈 열이다.
  const body = rows.slice(head + 2, foot - 1).map(row => row.slice(left, right - 2).trimEnd())
  return { bytes: screen.bytes, screen: rows, panel: { head, left, right, body } }
}

/**
 * `line`이 본문의 연속 행에 처음부터 끝까지 순서대로 있는 행 수이다. 없으면 0이다. 줄바꿈이 바꾼 공백은 비교하지 않는다.
 * 한 행이 줄의 일부인지만 보면 잘린 접두사나 빠진 중간 조각도 통과한다.
 */
function drawnRows(panel: Panel, line: string): number {
  const want = line.replace(/\s+/g, "")
  for (let start = 0; start < panel.body.length; start++) {
    let got = ""
    let y = start
    while (y < panel.body.length && got.length < want.length) got += panel.body[y++]!.replace(/\s+/g, "")
    if (got === want) return y - start
  }
  return 0
}

/** 본문에서 처음 보이는 결과의 번호이다. */
function firstResult(panel: Panel): number | undefined {
  const row = panel.body.find(line => /^\d+\. session /.test(line))
  return row === undefined ? undefined : Number.parseInt(row, 10)
}

/** 패널의 머리 행이 밝은 배경 위에 있는지 본다. TUI는 배경을 24비트 색으로 칠한다. */
function bright(screen: Screen, panel: Panel): boolean {
  const color = screen.backgrounds(panel.head)[panel.left]! & 0xffffff
  return (color >> 16) + ((color >> 8) & 0xff) + (color & 0xff) > 3 * 127
}

/** TUI의 프롬프트에 `/search <query>`를 입력하고, 서버가 보낸 그 결과의 줄들을 돌려준다. */
async function search(tui: Tui, feed: Feed, query: string): Promise<readonly string[]> {
  const cursor = feed.events.length
  // 명령 이름 뒤의 공백은 명령 팝업을 닫는다. 그래서 Enter가 줄 전체를 보낸다.
  await tui.type("/search")
  await tui.type(` ${query}`, `/search ${query}`)
  tui.terminal.write("\r")
  return messageLines((await feed.wait("rpc.opencode-omo-plugin.notice", { after: cursor })).data)
}

function messageLines(notice: unknown): readonly string[] {
  check(isRecord(notice) && typeof notice.message === "string", "the /search notice has no message")
  return notice.message.split("\n")
}

/** 한 결과의 줄들로 화면을 기다리고 확인한다. */
function watcher(screen: Screen, lines: readonly string[]) {
  /** 본문의 모든 행은 결과 텍스트의 한 줄에서 온 조각이다. 다른 글자는 없다. */
  const exact = (panel: Panel) => panel.body.every(row => row.trim() === "" || lines.some(line => line.includes(row.trim())))
  /** 패널이 없고, 결과의 첫 줄과 마지막 줄이 화면에 있다. 토스트이다. */
  const toasted = (view: View) => view.panel === undefined && [lines[0]!, lines.at(-1)!].every(line => plain(view.screen).includes(line.trim()))
  let titled: View | undefined
  const seen = () => {
    const view = read(screen)
    if (plain(view.screen).includes(lines[0]!)) titled = view
    return view
  }
  return {
    exact, toasted,
    /** 결과의 첫 줄을 보인 마지막 화면이다. */
    titled: () => titled,
    panel: (done: (panel: Panel) => boolean) => screen.until(seen, view => view.panel !== undefined && exact(view.panel) && done(view.panel)),
    toast: () => screen.until(seen, toasted),
    gone: () => screen.until(seen, view => view.panel === undefined && !plain(view.screen).includes(lines[0]!)),
  }
}

/** 한 TUI에서 한 확인의 기록이다: 실패 문장들과, 찍은 화면마다의 본문 요약(패널이 없으면 null). */
function recorder(env: Env, screen: Screen, prefix: string) {
  const failures: string[] = []
  const states: Record<string, { readonly rows: number; readonly first: string; readonly last: string } | null> = {}
  /** 확인한 스니펫마다 그 스니펫이 차지한 본문 행 수이다. */
  const wrapped: Record<string, number> = {}
  return {
    prefix, failures, states, wrapped,
    fail: (reason: string) => void failures.push(`${prefix}: ${reason}`),
    async shoot(state: string, view: View) {
      const name = `${prefix}-${state}`
      const shown = view.panel?.body.filter(row => row.trim() !== "")
      states[state] = view.panel && shown ? { rows: view.panel.body.length, first: shown[0] ?? "", last: shown.at(-1) ?? "" } : null
      await writeEvidence(join(evidence, `${name}.txt`), `${view.screen.join("\n")}\n`)
      await render(env, screen, view, evidence, { [name]: screen.full })
    },
  }
}

/** 한 터미널 크기에서 결과 50건의 패널을 열고, 모든 스크롤 키와 닫는 키를 확인하고, 다섯 화면을 찍는다. */
async function full(env: Env, host: QaHost, size: Size) {
  // given
  await using tui = await openTui(env, size)
  const { screen, terminal } = tui
  const record = recorder(env, screen, size.name)

  // when
  const lines = await search(tui, await host.events(), QUERY)
  check(lines[0] === `# Search: "${QUERY}" - ${RESULTS} results`, `the notice starts with ${JSON.stringify(lines[0])}`)
  const watch = watcher(screen, lines)
  const top = (panel: Panel) => panel.body[0] === lines[0]

  // then
  const open = await watch.panel(top)
  check(open, "the TUI showed no screen")
  if (!open.panel || !top(open.panel) || !watch.exact(open.panel)) {
    await record.shoot("open", watch.titled() ?? open)
    record.fail("the panel did not open with the result text; the screen after the notice is the open capture")
    return record
  }
  const body = open.panel.body
  if (firstResult(open.panel) !== 1) record.fail("the open panel does not show result 1")
  await record.shoot("open", open)

  /** 키를 보내고 본문이 `done`이 될 때까지 기다린다. 그렇게 되지 않으면 실패를 기록한다. */
  const press = async (key: keyof typeof KEYS, done: (panel: Panel) => boolean, expected: string) => {
    terminal.write(KEYS[key])
    const view = await watch.panel(done)
    if (!view?.panel || !done(view.panel)) record.fail(`the ${key} key did not ${expected}`)
    return view
  }
  const atTop = (panel: Panel) => panel.body.every((row, y) => row === body[y])

  const oneRowDown = (panel: Panel) => panel.body.slice(0, -1).every((row, y) => row === body[y + 1])

  const down = await press("down", oneRowDown, "move the text up by one row")
  if (down) await record.shoot("down", down)
  await press("up", atTop, "move the text back to the top")
  await press("j", oneRowDown, "move the text up by one row")
  await press("k", atTop, "move the text back to the top")
  const page = await press("pageDown", panel => (firstResult(panel) ?? 0) > 1 && panel.body[0] !== body[0], "show later results")
  if (page) await record.shoot("page", page)
  await press("pageUp", atTop, "move the text back to the top")
  const end = await press("end", panel => panel.body.findLast(row => row.trim() !== "")?.trim() === lines.at(-1)!.trim(),
    `show the last line ${JSON.stringify(lines.at(-1))}`)
  if (end) await record.shoot("end", end)
  // 본문 폭보다 긴 스니펫은 여러 행으로 접힌다. 찍은 화면 가운데 하나에 그런 스니펫 하나가 빠진 글자 없이 연속 행에 순서대로 있어야 한다.
  // 한 행이 결과의 일부인지만 보면(`exact`) 잘린 접두사나 빠진 중간 조각도 통과한다.
  const width = open.panel.right - open.panel.left - 2 - 3
  const long = lines.filter(line => /^ {3}(?!entry )\S/.test(line) && line.length - 3 > width)
  for (const view of [open, down, page, end]) {
    if (!view?.panel) continue
    for (const snippet of long) {
      const rows = drawnRows(view.panel, snippet)
      if (rows > 0) record.wrapped[snippet] = Math.max(record.wrapped[snippet] ?? 0, rows)
    }
  }
  if (!Object.values(record.wrapped).some(rows => rows >= 2)) record.fail(`no snippet longer than the panel (${long.length} of them) was drawn whole across wrapped rows`)
  await press("home", atTop, "move the text back to the top")
  terminal.write(wheelDown(open.panel.left + 8, open.panel.head + 4))
  const wheeled = await watch.panel(panel => !atTop(panel))
  if (!wheeled?.panel || atTop(wheeled.panel)) record.fail("the mouse wheel did not scroll the text")
  await press("home", atTop, "move the text back to the top")

  terminal.write(KEYS.escape)
  const closed = await screen.until(() => read(screen), view => view.panel === undefined)
  if (!closed || closed.panel) record.fail("the escape key did not close the panel")
  // 닫은 뒤에는 프롬프트가 다시 입력을 받는다.
  await tui.type(FOCUS_PROBE)
  await record.shoot("closed", read(screen))
  return record
}

/**
 * 표시 규칙의 다른 가지를 한 TUI에서 확인한다. 결과 없음은 한 줄이고 토스트이다. 결과 2건은 그 텍스트의 높이인 패널이다.
 * 이 TUI가 보이지 않는 세션의 결과는 토스트이다. 그 명령은 HTTP API로 그 세션에 보낸다.
 */
async function branches(env: Env, host: QaHost, elsewhere: Session) {
  // given
  const feed = await host.events()
  await using tui = await openTui(env, SIZES[0])
  const { screen, terminal } = tui
  const record = recorder(env, screen, SIZES[0].name)

  // when / then
  const none = watcher(screen, await search(tui, feed, NO_MATCH))
  const told = await none.toast()
  if (!told || !none.toasted(told) || !plain(told.screen).includes(`No matches for "${NO_MATCH}".`)) record.fail("the no-match notice is not a toast")
  if (told) await record.shoot("none", told)
  // 토스트는 5초 뒤에 사라진다. 다음 화면에 남지 않게 기다린다.
  await none.gone()

  const lines = await search(tui, feed, FEW)
  const whole = (panel: Panel) => panel.body[0] === lines[0] && panel.body.at(-1)?.trim() === lines.at(-1)!.trim()
  const short = await watcher(screen, lines).panel(whole)
  if (!short?.panel || !whole(short.panel)) record.fail("the short result is not a panel as tall as its text")
  if (short) await record.shoot("short", short)
  // 머리 행의 `esc`를 누르면 패널이 닫힌다. 닫히지 않으면 키로 닫고 다음 확인을 계속한다.
  if (short?.panel) terminal.write(click(short.panel.right - 2, short.panel.head))
  const clicked = await screen.until(() => read(screen), view => view.panel === undefined)
  if (clicked?.panel) {
    record.fail("a click on esc did not close the panel")
    terminal.write(KEYS.escape)
    await screen.until(() => read(screen), view => view.panel === undefined)
  }

  const cursor = feed.events.length
  await host.command(elsewhere, FEW, "search")
  const other = watcher(screen, messageLines((await feed.wait("rpc.opencode-omo-plugin.notice", {
    after: cursor, match: sessionEvent(elsewhere.sessionID),
  })).data))
  const aside = await other.toast()
  if (!aside || !other.toasted(aside)) record.fail("the result of a session that is not on screen is not a toast")
  if (aside) await record.shoot("elsewhere", aside)
  return record
}

/** 밝은 테마에서 연 패널을 찍는다. TUI 설정의 `theme.mode`가 테마를 고정한다. */
async function light(env: Env, host: QaHost) {
  // given
  await writeFile(join(env.env.OPENCODE_CONFIG_DIR, "cli.json"), JSON.stringify({ theme: { mode: "light" } }))
  await using tui = await openTui(env, SIZES[0])
  const record = recorder(env, tui.screen, `${SIZES[0].name}-light`)

  // when
  const lines = await search(tui, await host.events(), QUERY)
  const top = (panel: Panel) => panel.body[0] === lines[0]
  const open = await watcher(tui.screen, lines).panel(top)

  // then
  if (!open?.panel || !top(open.panel)) record.fail("the panel did not open")
  else if (!bright(tui.screen, open.panel)) record.fail("the panel is not on a light background")
  if (open) await record.shoot("open", open)
  return record
}

async function run(): Promise<number> {
  const env = await createQaEnv({ pluginSpec: { package: spec, options: { backstop: false } }, login: false })
  try {
    await using scope = new AsyncDisposableStack()
    const host = new QaHost(env, AbortSignal.timeout(RUN_CAP_MS))
    scope.defer(() => host.close())
    await host.events()
    await host.plugin()
    const elsewhere = await seed(env, host)
    const records = []
    for (const size of SIZES) records.push(await full(env, host, size))
    records.push(await branches(env, host, elsewhere))
    records.push(await light(env, host))
    const failures = records.flatMap(record => record.failures)
    await writeEvidence(join(evidence, "receipt.json"), `${JSON.stringify({
      pass: failures.length === 0, failures, plugin: host.pluginSources[env.work], sizes: SIZES,
      queries: { full: QUERY, few: FEW, none: NO_MATCH },
      states: Object.fromEntries(records.flatMap(record => Object.entries(record.states).map(([state, shown]) => [`${record.prefix}-${state}`, shown]))),
      wrapped: Object.fromEntries(records.filter(record => Object.keys(record.wrapped).length > 0).map(record => [record.prefix, record.wrapped])),
    }, null, 2)}\n`)
    for (const record of records) {
      for (const [state, shown] of Object.entries(record.states)) {
        console.log(shown
          ? `${record.prefix}-${state}: panel, ${shown.rows} body rows, ${JSON.stringify(shown.first)} ... ${JSON.stringify(shown.last)}`
          : `${record.prefix}-${state}: no panel`)
      }
    }
    if (failures.length === 0) {
      console.log(`PASS the /search panel shows ${RESULTS} results, scrolls and closes at ${SIZES.map(size => `${size.cols}x${size.rows}`).join(" and ")}`)
      console.log("PASS a no-match notice and a result for a session that is not on screen stay toasts; a short result is a short panel")
    }
    for (const failure of failures) console.log(`FAIL ${failure}`)
    console.log(`evidence: ${evidence}`)
    return failures.length === 0 ? 0 : 1
  } finally {
    console.log(`cleanup: ${JSON.stringify(await env.stop())}`)
  }
}

try {
  process.exitCode = await run()
} catch (error) { // no-excuse-ok: catch -- CLI 경계이다.
  console.error(`FAIL ${error instanceof Error ? error.message : "unknown QA failure"}`)
  process.exitCode = 1
}
