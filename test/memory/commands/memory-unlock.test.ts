import { describe, expect, it } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { memoryWriterLockPath } from "../../../src/memory/core/locks/domains.ts"
import { createLockRecord } from "../../../src/memory/core/locks/lock-record.ts"
import { fixture, writeRepo } from "./fixture.ts"

async function lockedRepo() {
  const setup = await fixture()
  await setup.seedRepo()
  const index = writeRepo(setup.paths.repo, ".git/index.lock", "")
  return { ...setup, index, writer: memoryWriterLockPath(setup.paths.locks) }
}

describe("/memory unlock", () => {
  it("resolves a relative lock path and offers --force without removing it", async () => {
    // 주어진 상태: 저장소 안에 남은 인덱스 잠금이 있다.
    const { command, index } = await lockedRepo()

    // 실행: 상대 경로를 확인한다.
    const notice = await command("memory", "unlock .git/index.lock")

    // 확인: 절대 경로를 안내하고 잠금을 보존한다.
    expect(notice.variant).toBe("info")
    expect(notice.message).toContain(`/memory unlock ${index} --force`)
    expect(existsSync(index)).toBe(true)
  })

  it("removes only the selected Git lock with --force", async () => {
    // 주어진 상태: 인덱스 잠금과 브랜치 잠금이 남아 있다.
    const { command, index, paths } = await lockedRepo()
    const ref = writeRepo(paths.repo, ".git/refs/heads/other.lock", "keep")

    // 실행: 인덱스 잠금만 제거한다.
    const notice = await command("memory", "unlock --force .git/index.lock")

    // 확인: 요청한 잠금만 없어졌다.
    expect(notice.message).toContain(index)
    expect(existsSync(index)).toBe(false)
    expect(existsSync(ref)).toBe(true)
  })

  it.each(["outside.lock", ".git/config"])("refuses %s because it is not a Git lock, even with --force", async (path) => {
    // 주어진 상태: 파일이 Git 잠금 경로에 해당하지 않는다.
    const { command, paths, index } = await lockedRepo()
    const target = path === ".git/config" ? join(paths.repo, path) : writeRepo(paths.repo, path, "keep")

    // 실행: 강제로 해당 경로를 요청한다.
    const action = command("memory", `unlock ${path} --force`)

    // 확인: 경로 검사가 제거를 막는다.
    await expect(action).rejects.toThrow(`${target} is not a git lock file of the memory repository`)
    expect(existsSync(target)).toBe(true)
    expect(existsSync(index)).toBe(true)
  })

  it("retains the lock when the writer record is unreadable even with --force", async () => {
    // 주어진 상태: 작성자 잠금 기록을 읽을 수 없다.
    const { command, index, paths, writer } = await lockedRepo()
    writeRepo(paths.locks, "memory-write.lock", "{not json")

    // 실행: 강제로 인덱스 잠금을 제거한다.
    const action = command("memory", "unlock .git/index.lock --force")

    // 확인: 불확실한 작성자와 그 기록을 알리고 제거하지 않는다.
    await expect(action).rejects.toThrow("Not removed: the memory writer could not be determined")
    await expect(action).rejects.toThrow(writer)
    expect(existsSync(index)).toBe(true)
  })

  it("retains the lock when a live memory writer is recorded even with --force", async () => {
    // 주어진 상태: 현재 프로세스가 작성자 잠금에 기록되어 있다.
    const { command, index, paths } = await lockedRepo()
    const record = await createLockRecord("memory-write")
    writeRepo(paths.locks, "memory-write.lock", JSON.stringify(record))

    // 실행: 강제로 인덱스 잠금을 제거한다.
    const action = command("memory", `unlock ${index} --force`)

    // 확인: 살아 있는 작성자가 제거를 막는다.
    await expect(action).rejects.toThrow("Not removed: a live process is still using this lock")
    expect(existsSync(index)).toBe(true)
  })
})
