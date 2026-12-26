// 실제 opencode 웹 UI에서 부모 세션의 `task` 줄을 찍고 누른다. 자기 브라우저를 쓰는 자식 프로세스이다(`bun qa/lib/web-ui.ts <JSON>`).
// QA 실행 표시를 가진 환경으로 시작한다. 그래서 하네스의 정리가 이 브라우저를 찾는다. Chrome은 쓸 수 있는 HOME과 XDG 경로가 있어야
// 뜬다(실제 HOME이 읽기 전용이면 signal 5로 죽는다). 표준 출력의 마지막 줄은 결과 JSON이다.
//   입력 JSON: { url, password, parent, child, phase, evidence }
//   - 접속: 첫 화면의 "Use password"를 누르고 서버 주소와 비밀번호를 넣는다.
//   - 부모 세션 화면을 `<phase>-web-session.png`로 찍는다.
//   - task 도구 줄(`tool-part-wrapper`)을 누르고 화면 경로가 바뀌는지 본다(`<phase>-web-row-click.png`).
//   - 완료 알림 링크(`session-timeline-notice`)가 있으면 누르고 자식 세션이 열리는지 본다(`<phase>-web-notice-click.png`).
import { join } from "node:path"

type Input = {
  readonly url: string; readonly password: string; readonly parent: string; readonly child: string
  readonly phase: string; readonly evidence: string
}

const CAP_MS = 30_000
/** 눌린 줄이 화면을 바꾸는지 보는 시간이다. 바꾸는 줄(완료 알림)은 이 시간 안에 경로를 바꾼다. */
const NAVIGATION_WINDOW_MS = 3_000
const WIDTH = 1280
const HEIGHT = 800

const input = JSON.parse(process.argv[2] ?? "") as Input
await using view = new Bun.WebView({ width: WIDTH, height: HEIGHT, backend: { type: "chrome", url: false } })

/** 페이지의 조건이 참이 될 때까지 DOM 변경마다 다시 본다. 제한 시간이 지나면 false이다. */
const until = (condition: string, ms = CAP_MS) => view.evaluate<boolean>(`new Promise((resolve) => {
  const ok = () => { try { return !!(${condition}) } catch { return false } }
  if (ok()) return resolve(true)
  const timer = setTimeout(() => { observer.disconnect(); resolve(false) }, ${ms})
  const observer = new MutationObserver(() => { if (ok()) { clearTimeout(timer); observer.disconnect(); resolve(true) } })
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
})`)
const require = async (condition: string, reason: string) => {
  if (!await until(condition)) throw new Error(`the web UI did not show ${reason}`)
}
const pressText = (text: string) => view.evaluate(`[...document.querySelectorAll('button')].find((e) => e.textContent?.trim() === ${JSON.stringify(text)})?.click()`)
const fill = (name: string, value: string) => view.evaluate(`(() => {
  const field = document.querySelector('input[name=${name}]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)})
  field.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
/** `element`는 요소 하나를 돌려주는 페이지 안의 식이다. */
const center = (element: string) => view.evaluate<{ x: number; y: number } | null>(`(() => {
  const box = (${element})?.getBoundingClientRect()
  return box ? { x: box.x + Math.min(40, box.width / 2), y: box.y + Math.min(10, box.height / 2) } : null
})()`)
const path = () => view.evaluate<string>("location.pathname")
const shoot = async (name: string) => Bun.write(join(input.evidence, `${input.phase}-${name}.png`), await view.screenshot())

await view.navigate(input.url)
await require("document.body.innerText.includes('Use password')", "the sign-in screen")
await pressText("Use password")
await require("document.querySelector('input[name=password]')", "the password form")
await fill("server", input.url)
await fill("password", input.password)
await pressText("Connect")
await require("!document.body.innerText.includes('Connect to a server')", "the signed-in home")
// 세션 경로는 `/server/<서버 주소의 base64url>/session/<id>`이다(실측).
const sessionPath = (id: string) => `/server/${Buffer.from(input.url).toString("base64url")}/session/${id}`
await view.navigate(new URL(sessionPath(input.parent), input.url).href)
// 부모는 task 전에 다른 도구(예: todo)를 부를 수 있다. 그래서 첣 wrapper가 아니라 task를 포함한 wrapper를 고른다.
const TASK_ROW = "[...document.querySelectorAll('[data-component=tool-part-wrapper]')].find((e) => /\\btask\\b/.test(e.textContent))"
await require(TASK_ROW, "the task row")
const row = await view.evaluate<string>(`(${TASK_ROW}).innerText`)
await shoot("web-session")

const at = await center(TASK_ROW)
if (!at) throw new Error("the task row has no box")
await view.click(at.x, at.y)
const rowOpened = await until(`location.pathname.endsWith(${JSON.stringify(input.child)})`, NAVIGATION_WINDOW_MS)
await shoot("web-row-click")
if (rowOpened) await view.navigate(new URL(sessionPath(input.parent), input.url).href)

const notice = await until("document.querySelector('a[data-slot=session-timeline-notice]')", input.phase === "done" ? CAP_MS : NAVIGATION_WINDOW_MS)
let noticeOpened = false
if (notice) {
  const link = await center("document.querySelector('a[data-slot=session-timeline-notice]')")
  if (!link) throw new Error("the notice link has no box")
  await view.click(link.x, link.y)
  noticeOpened = await until(`location.pathname.endsWith(${JSON.stringify(input.child)})`)
  await shoot("web-notice-click")
}
console.log(JSON.stringify({ row: row.replace(/\s+/g, " ").slice(0, 160), rowOpened, notice, noticeOpened, path: await path() }))
