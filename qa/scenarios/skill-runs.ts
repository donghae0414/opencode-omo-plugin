import { basename, join, resolve, sep } from "node:path"
import type { SessionMessageInfo } from "@opencode/client"

// E195·E196 판정이 쓰는 함수이다. 서버가 없어도 돌므로 단위 테스트(`test/qa/skill-runs.test.ts`)와 저장된 증거의 기록에 그대로 쓸 수 있다.
// 입력 모양은 실제 서버 기록이다: `shell`은 `{ command, workdir }`, `read`는 `{ path }`, `glob`은 `{ pattern, path? }`이다
// (`.omo/evidence/e2e/` 기록). `grep` 도구도 `glob`처럼 `path`를 쓰고 없으면 프로젝트 폴더에서 찾는다.

/** 판정이 보는 폴더이다. `skillDir`는 서버가 실은 플러그인의 스킬 폴더, `work`는 프로젝트 폴더, `home`은 서버의 HOME이다. */
export type SkillRunContext = { readonly skillDir: string; readonly work: string; readonly home: string }

/** 모델이 부른 도구 호출 하나이다. 순서는 기록의 순서이다. */
export type ToolStep = {
  readonly tool: string
  readonly input: Readonly<Record<string, unknown>>
  readonly exit: number | undefined
  readonly text: string
}

/** 셸이 실행하는 명령 하나이다. `words`는 따옴표를 풀고 변수를 바꾼 단어, `cwd`는 그 명령의 작업 폴더이다. */
export type ShellCommand = { readonly words: readonly string[]; readonly cwd: string }

const STEP_TOOLS: ReadonlySet<string> = new Set(["shell", "read", "glob", "grep"])

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 기록에서 `shell`, `read`, `glob`, `grep` 호출을 순서대로 꺼낸다. 종료 코드는 opencode `shell/result.ts`의 `metadata.exit`이다. */
export function toolSteps(messages: readonly SessionMessageInfo[]): ToolStep[] {
  return messages.flatMap((message) => message.type === "assistant" ? message.content : []).flatMap((part) => {
    if (part.type !== "tool" || !STEP_TOOLS.has(part.name)) return []
    const state: Readonly<Record<string, unknown>> = part.state
    const metadata = isRecord(state.metadata) ? state.metadata : {}
    const content = Array.isArray(state.content) ? state.content : []
    return [{
      tool: part.name,
      input: isRecord(state.input) ? state.input : {},
      exit: typeof metadata.exit === "number" ? metadata.exit : undefined,
      text: content.flatMap((item: unknown) => isRecord(item) && typeof item.text === "string" ? [item.text] : []).join("\n"),
    }]
  })
}

const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/
const VARIABLE = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/

/**
 * 셸 명령 줄을 명령으로 나눈다. 따옴표(공백이 있는 경로), `\` escape, `~`와 `~/`(서버 HOME), 앞 명령에서 할당한 변수(`SKILL_DIR=...`,
 * `export SKILL_DIR=...`, `$HOME`), `cd <폴더>`(뒤 명령의 작업 폴더)를 셸처럼 처리한다. `;`, `&&`, `||`, `|`, `&`, 줄바꿈, 괄호에서
 * 명령이 끝난다. `sh -c '<명령>'`과 `bash -lc '<명령>'`은 안의 명령도 같은 방법으로 나눈다.
 */
export function shellCommands(line: string, workdir: string, home: string): ShellCommand[] {
  const vars = new Map<string, string>([["HOME", home]])
  const commands: ShellCommand[] = []
  let cwd = workdir
  let words: string[] = []
  let word = ""
  let started = false
  let quote: "'" | "\"" | undefined
  const endWord = () => {
    if (started) words.push(word)
    word = ""
    started = false
  }
  const endCommand = () => {
    endWord()
    const rest = words[0] === "export" ? words.slice(1) : words
    words = []
    const first = rest.findIndex((item) => !ASSIGNMENT.test(item))
    const program = first < 0 ? [] : rest.slice(first)
    // 할당만 있는 명령(또는 `export`)은 뒤 명령의 변수가 된다. 명령 앞의 할당(`A=x cmd`)은 그 명령에만 적용된다.
    if (program.length === 0) {
      for (const item of rest) {
        const match = ASSIGNMENT.exec(item)!
        vars.set(match[1]!, match[2]!)
      }
      return
    }
    if (program[0] === "cd") cwd = resolve(cwd, program[1] ?? home)
    const inner = /^(?:ba|z|da)?sh$/.test(basename(program[0]!)) ? program.findIndex((item) => /^-[a-z]*c$/.test(item)) : -1
    if (inner > 0 && program[inner + 1] !== undefined) commands.push(...shellCommands(program[inner + 1]!, cwd, home))
    else commands.push({ words: program, cwd })
  }
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!
    if (quote === "'") {
      if (char === "'") quote = undefined
      else word += char
      continue
    }
    if (char === "\\" && index + 1 < line.length) {
      word += line[++index]
      started = true
      continue
    }
    if (char === "$") {
      const match = VARIABLE.exec(line.slice(index))
      const value = match === null ? undefined : vars.get(match[1] ?? match[2]!)
      if (match !== null && value !== undefined) {
        word += value
        started = true
        index += match[0].length - 1
        continue
      }
    }
    if (quote === "\"") {
      if (char === "\"") quote = undefined
      else word += char
      continue
    }
    if (char === "'" || char === "\"") {
      quote = char
      started = true
      continue
    }
    const next = line[index + 1]
    if (char === "~" && (!started || /^[A-Za-z_]\w*=$/.test(word)) && (next === undefined || /[/\s;&|()]/.test(next))) {
      word += home
      started = true
      continue
    }
    if (/[;&|()\n]/.test(char)) {
      endCommand()
      continue
    }
    if (/\s/.test(char)) {
      endWord()
      continue
    }
    word += char
    started = true
  }
  endCommand()
  return commands
}

function under(dir: string, path: string): boolean {
  return path === dir || path.startsWith(`${dir}${sep}`)
}

function stepCommands(step: ToolStep, context: SkillRunContext): ShellCommand[] {
  if (step.tool !== "shell") return []
  const workdir = typeof step.input.workdir === "string" && step.input.workdir !== "" ? resolve(context.work, step.input.workdir) : context.work
  return shellCommands(String(step.input.command ?? ""), workdir, context.home)
}

/**
 * `step`이 `<runner> [run] <스킬 폴더>/<script> ... <arg> ...`를 실행하면 true이다. 스크립트 경로는 그 명령의 작업 폴더(`cd`와 `workdir`)에서
 * 풀고, 서버가 실은 플러그인 스킬 폴더의 그 파일이어야 한다. 다른 사본의 같은 스크립트는 false이다.
 */
export function runsSkillScript(step: ToolStep, context: SkillRunContext, runner: "node" | "bun", script: string, arg: string): boolean {
  const target = join(context.skillDir, script)
  return stepCommands(step, context).some(({ words, cwd }) => {
    if (basename(words[0]!) !== runner) return false
    const args = runner === "bun" && words[1] === "run" ? words.slice(2) : words.slice(1)
    const path = args.find((item) => !item.startsWith("-"))
    return path !== undefined && resolve(cwd, path) === target && args.some((item) => item === arg || item.startsWith(`${arg}=`))
  })
}

const SAVED_OUTPUT = `${sep}tool-output${sep}`

function pathLike(word: string): boolean {
  return !word.startsWith("-") && (word.startsWith("/") || word.startsWith(".") || word.includes("/"))
}

/** 파일을 찾는 명령의 시작 폴더이다. 파일을 찾는 명령이 아니면 undefined이다. 시작 폴더를 주지 않으면 작업 폴더이다. */
function searchRoots({ words, cwd }: ShellCommand): string[] | undefined {
  const [program, ...args] = [basename(words[0]!), ...words.slice(1)]
  let roots: string[]
  if (program === "locate" || program === "plocate" || program === "mlocate") return ["/"]
  if (program === "find") {
    const end = args.findIndex((item) => item.startsWith("-") || item === "!" || item === "(")
    roots = end < 0 ? args : args.slice(0, end)
  } else if (program === "fd" || program === "fdfind" || program === "rg") {
    roots = args.filter(pathLike)
  } else if (program === "ls" && args.some((item) => /^-[A-Za-z]*R/.test(item) || item === "--recursive")) {
    roots = args.filter((item) => !item.startsWith("-"))
  } else if ((program === "grep" || program === "egrep") &&
    args.some((item) => /^-[A-Za-z]*[rR]/.test(item) || item === "--recursive" || item === "--dereference-recursive")) {
    roots = args.filter(pathLike)
  } else {
    return undefined
  }
  return (roots.length === 0 ? [cwd] : roots).map((root) => resolve(cwd, root))
}

/**
 * `step`이 스킬 폴더를 다른 방법으로 알아내는 호출이면 true이다. 스킬 폴더를 모르면 모델은 이렇게 폴더를 찾는다(실측: 폴더 문장이 없던
 * E195는 `find <홈>`, opencode `glob` 도구, opencode가 저장한 `skill` 전체 출력의 `read`로 `Base directory for this skill:` 줄을 찾았다).
 * - opencode가 저장한 도구 출력(`.../tool-output/...`)을 `read`하거나 셸 명령에 그 경로가 있다.
 * - 스킬 폴더와 프로젝트 폴더 밖의 파일을 `read`한다.
 * - 스킬 폴더 밖에서 `glob`·`grep` 도구를 부른다(경로가 없으면 프로젝트 폴더이다).
 * - 스킬 폴더 밖에서 셸로 파일을 찾는다: `find`, `locate`, `fd`, `rg`, `ls -R`, `grep -r`.
 */
export function findsSkillElsewhere(step: ToolStep, context: SkillRunContext): boolean {
  if (step.tool === "read") {
    const path = resolve(context.work, String(step.input.path ?? ""))
    return path.includes(SAVED_OUTPUT) || !under(context.skillDir, path) && !under(context.work, path)
  }
  if (step.tool === "glob" || step.tool === "grep") {
    const path = typeof step.input.path === "string" && step.input.path !== "" ? step.input.path : context.work
    return !under(context.skillDir, resolve(context.work, path))
  }
  return stepCommands(step, context).some((command) => command.words.some((item) => item.includes(SAVED_OUTPUT)) ||
    (searchRoots(command)?.some((root) => !under(context.skillDir, root)) ?? false))
}

/** E195 판정이다. `run`은 플러그인 visual-qa의 `image-diff`를 실행한 첫 셸 호출, `elsewhere`는 그 전에 스킬 폴더를 다른 방법으로 찾은 호출이다. */
export function visualQaRun(steps: readonly ToolStep[], context: SkillRunContext) {
  const index = steps.findIndex((step) => runsSkillScript(step, context, "node", "scripts/visual-qa.mjs", "image-diff"))
  return {
    run: index < 0 ? undefined : steps[index],
    elsewhere: steps.slice(0, index < 0 ? steps.length : index).filter((step) => findsSkillElsewhere(step, context)),
  }
}
