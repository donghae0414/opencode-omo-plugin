import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fixture, git, PERSONA, SESSION, writeRepo } from "./fixture.ts"

const PERSONA_PATH = "system/persona.md"
const BACKUP = "memory-backup-20260816-120000"
const backups = (root: string) => readdirSync(root).filter((name) => name.startsWith("memory-backup-")).sort()

describe("/memfs repository state", () => {
  it("initializes a bound repository", async () => {
    // 주어진 상태: 세션에 연결된 저장소가 아직 없다.
    const { command, paths } = await fixture()

    // 실행: 새 저장소를 초기화한다.
    const { message, variant } = await command("memfs", "init")

    // 확인: 저장소와 HEAD가 생성된다.
    expect(variant).toBe("info")
    expect(message).toContain(`initialized memory repository at ${paths.repo}`)
    expect(git(paths.repo, "rev-parse", "--verify", "HEAD")).toMatch(/^[0-9a-f]{40}$/)
  })

  it("preserves HEAD and working changes on repeat init", async () => {
    // 주어진 상태: 커밋과 저장하지 않은 파일이 있는 저장소이다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const head = git(paths.repo, "rev-parse", "HEAD")
    const edited = writeRepo(paths.repo, PERSONA_PATH, "unsaved")

    // 실행: 초기화를 다시 요청한다.
    const { message } = await command("memfs", "init")

    // 확인: 기존 커밋과 파일을 그대로 둔다.
    expect(message).toContain(`memory repository already initialized at ${paths.repo}`)
    expect(git(paths.repo, "rev-parse", "HEAD")).toBe(head)
    expect(readFileSync(edited, "utf8")).toBe("unsaved")
  })

  it("refuses /memfs init for a conflicting session without creating the configured repository", async () => {
    // 주어진 상태: 저장된 세션은 A에 연결되고 새 설정은 B를 지정한다.
    const { paths, register, seedRepo } = await fixture({ agent: "identity-a" })
    await seedRepo()
    const conflict = await register({ agent: "identity-b" })
    const configured = await conflict.sessions.get("fresh-session-for-identity-b")
    if (configured === undefined) throw new Error("unbound fixture session did not resolve identity B")
    const otherRepo = configured.paths.repo
    expect(otherRepo).not.toBe(paths.repo)
    expect(await conflict.sessions.get(SESSION)).toBeUndefined()
    expect(existsSync(otherRepo)).toBe(false)

    // 실행: 충돌하는 세션에서 새 저장소 초기화를 요청한다.
    const action = conflict.command("memfs", "init")

    // 확인: 바인딩을 요구하며 어느 저장소도 바꾸지 않는다.
    await expect(action).rejects.toThrow("no memory identity resolved; check the memory config for this project")
    expect(existsSync(otherRepo)).toBe(false)
    expect(readFileSync(join(paths.repo, PERSONA_PATH), "utf8")).toBe(PERSONA)
  })

  it.each([["doctor", ""], ["memfs", "status"]])("rejects /%s when the session binding conflicts", async (name, args) => {
    // 주어진 상태: 저장된 identity 대신 다른 identity가 설정되어 있다.
    const { register, seedRepo } = await fixture({ agent: "identity-a" })
    await seedRepo()
    const conflict = await register({ agent: "identity-b" })

    // 실행: 연결을 요구하는 명령을 실행한다.
    const action = conflict.command(name, args)

    // 확인: 연결 오류를 알린다.
    await expect(action).rejects.toThrow("memory is not bound to this session")
  })

  it.each([
    ["clean", "info", "Working tree: clean"],
    ["dirty", "warning", "Working tree: dirty - 1 entry"],
  ] as const)("reports a %s working tree and the committed HEAD", async (state, variant, workingTree) => {
    // 주어진 상태: 커밋 뒤 작업 트리를 그대로 두거나 파일을 수정한다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    if (state === "dirty") writeRepo(paths.repo, PERSONA_PATH, "modified")
    const head = git(paths.repo, "rev-parse", "--short=8", "HEAD")

    // 실행: 저장소 상태를 요청한다.
    const notice = await command("memfs", "status")

    // 확인: HEAD와 작업 트리 상태에 맞는 알림을 준다.
    expect(notice.variant).toBe(variant)
    expect(notice.message).toContain(`HEAD: ${head}`)
    expect(notice.message).toContain(workingTree)
  })

  it.each(["status", "tokens"])("%s suggests initialization when the repository does not exist", async (subcommand) => {
    // 주어진 상태: 세션은 연결됐지만 저장소는 없다.
    const { command } = await fixture()

    // 실행: 저장소가 필요한 명령을 실행한다.
    const action = command("memfs", subcommand)

    // 확인: 오류에 초기화 명령을 제시한다.
    await expect(action).rejects.toThrow(/no memory repository .*\/memfs init first/)
  })

  it("suggests mirror setup when sync has no configured mirror", async () => {
    // 주어진 상태: 미러가 없는 저장소가 있다.
    const { command, seedRepo } = await fixture()
    await seedRepo()

    // 실행: 미러 동기화를 요청한다.
    const action = command("memfs", "sync")

    // 확인: 미러 설정 명령을 제시한다.
    await expect(action).rejects.toThrow("no memory repository mirror configured; set one with /memory-repository set <url>")
  })

  it.each([
    ["", "usage: /memfs <status|init|sync|repair|reset|backup|restore|diff|tokens>"],
    ["frobnicate", "unknown /memfs subcommand: frobnicate"],
  ])("rejects invalid dispatch input %j", async (args, expected) => {
    // 주어진 상태: 세션에 명령이 등록되어 있다.
    const { command } = await fixture()

    // 실행: 빈 인자 또는 모르는 하위 명령을 넘긴다.
    const action = command("memfs", args)

    // 확인: 명령이 사용법 또는 이름 오류를 준다.
    await expect(action).rejects.toThrow(expected)
  })
})

describe("/memfs backups", () => {
  it("refuses reset without --force before making any backup or changes", async () => {
    // 주어진 상태: 백업 없이 저장소에 원본이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()

    // 실행: --force 없이 초기화를 요청한다.
    const action = command("memfs", "reset")

    // 확인: 명령을 거부하고 파일과 백업 목록이 그대로다.
    await expect(action).rejects.toThrow("/memfs reset --force")
    expect(backups(paths.root)).toEqual([])
    expect(readFileSync(join(paths.repo, PERSONA_PATH), "utf8")).toBe(PERSONA)
  })

  it("copies the working tree and old HEAD before resetting with --force", async () => {
    // 주어진 상태: 커밋 뒤 수정한 파일이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    writeRepo(paths.repo, PERSONA_PATH, "unsaved")
    const oldHead = git(paths.repo, "rev-parse", "HEAD")

    // 실행: 강제 초기화한다.
    const { message } = await command("memfs", "reset --force")

    // 확인: 새 HEAD를 만들고 백업에는 이전 HEAD와 수정한 파일을 남긴다.
    const backupDir = join(paths.root, BACKUP)
    expect(message).toContain(backupDir)
    expect(backups(paths.root)).toEqual([BACKUP])
    expect(readFileSync(join(backupDir, PERSONA_PATH), "utf8")).toBe("unsaved")
    expect(git(backupDir, "rev-parse", "HEAD")).toBe(oldHead)
    expect(git(paths.repo, "rev-parse", "HEAD")).not.toBe(oldHead)
    expect(existsSync(join(paths.repo, PERSONA_PATH))).toBe(false)
  })

  it("creates a timestamped sibling copy without replacing an existing backup", async () => {
    // 주어진 상태: 동일한 시각으로 만든 백업과 새 원본이 있다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    const old = writeRepo(paths.root, `${BACKUP}/${PERSONA_PATH}`, "older backup")

    // 실행: 새 백업을 만든다.
    const { message } = await command("memfs", "backup")

    // 확인: 두 사본이 서로 다른 이름으로 보존된다.
    expect(message).toBe(`backup written to ${join(paths.root, `${BACKUP}-2`)}`)
    expect(backups(paths.root)).toEqual([BACKUP, `${BACKUP}-2`])
    expect(readFileSync(old, "utf8")).toBe("older backup")
    expect(readFileSync(join(paths.root, `${BACKUP}-2`, PERSONA_PATH), "utf8")).toBe(PERSONA)
  })

  it("restores the exact name and keeps a safety copy of displaced data", async () => {
    // 주어진 상태: 백업 이후 원본을 편집했다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    await command("memfs", "backup")
    const original = writeRepo(paths.repo, PERSONA_PATH, "edited after backup")

    // 실행: 정확한 백업 이름을 넘긴다.
    await command("memfs", `restore ${BACKUP}`)

    // 확인: 요청한 사본을 복원하고 밀려난 데이터를 보존한다.
    expect(readFileSync(original, "utf8")).toBe(PERSONA)
    expect(backups(paths.root)).toEqual([BACKUP, `${BACKUP}-2`])
    expect(readFileSync(join(paths.root, `${BACKUP}-2`, PERSONA_PATH), "utf8")).toBe("edited after backup")
  })

  it("says when no backup exists", async () => {
    // 주어진 상태: 백업 없는 저장소가 있다.
    const { command, seedRepo } = await fixture()
    await seedRepo()

    // 실행: 복원을 요청한다.
    const action = command("memfs", "restore")

    // 확인: 백업이 없다는 오류를 준다.
    await expect(action).rejects.toThrow("no backups found")
  })

  it.each(["", "memory-backup-20260816", "..", `./${BACKUP}`, `../identity-a/${BACKUP}`])(
    "refuses a missing, non-exact or path-like restore name %j",
    async (name) => {
      // 주어진 상태: 지정할 수 있는 백업과 그 뒤에 편집한 원본이 있다.
      const { command, paths, seedRepo } = await fixture({ agent: "identity-a" })
      await seedRepo()
      await command("memfs", "backup")
      const current = writeRepo(paths.repo, PERSONA_PATH, "keep current")

      // 실행: 유효한 이름을 정확히 지정하지 않고 복원을 요청한다.
      const action = command("memfs", `restore ${name}`)

      // 확인: 사용 가능한 이름을 알리고 원본을 그대로 둔다.
      const prefix = name === "" ? "specify a backup name: /memfs restore <name>" : `unknown backup: ${name}`
      await expect(action).rejects.toThrow(`${prefix}; available: ${BACKUP}`)
      expect(readFileSync(current, "utf8")).toBe("keep current")
      expect(backups(paths.root)).toEqual([BACKUP])
    },
  )
})

describe("/memfs diff", () => {
  it.each(["clean", "modified"])("reports a %s tracked file with the matching notice level", async (state) => {
    // 주어진 상태: 추적 파일을 그대로 두거나 수정한다.
    const { command, paths, seedRepo } = await fixture()
    await seedRepo()
    if (state === "modified") writeRepo(paths.repo, PERSONA_PATH, PERSONA.replace("seeded persona", "edited persona"))

    // 실행: 변경 내역을 요청한다.
    const { variant, message } = await command("memfs", "diff")

    // 확인: 변경이 없거나 실제 수정 행을 받은 경우를 구분한다.
    if (state === "modified") {
      expect(variant).toBe("warning")
      expect(message).toContain(PERSONA_PATH)
      expect(message).toMatch(/^\+edited persona$/m)
    } else {
      expect(variant).toBe("info")
      expect(message).toBe("No changes.")
    }
  })
})
