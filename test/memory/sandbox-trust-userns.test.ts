// omo-native `test/trust-userns.test.ts`(oh-my-openagent ceec5ecc4b)를 이식했다.
// 바꾼 점:
// - 플러그인의 가져오기 경로를 쓴다.
// - 이식 범위 밖인 trust-generation의 검사만 제외했다.

import { expect, test } from "bun:test"
import { lstatSync } from "node:fs"
import {
  attestUsernsRoots,
  attestedOverflowRoot,
  inheritedTrustPaths,
  readUsernsView,
  USERNS_ROOTS_ENV,
} from "../../src/memory/sandbox-trust-userns"

const NAMESPACED_MAP = "      1000       1000          1\n"
const INITIAL_MAP = "         0          0 4294967295\n"
const proc = (files: Record<string, string>) => (path: string) => {
  const text = files[path]
  if (text === undefined) throw Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" })
  return text
}
const sandboxed = proc({ "/proc/self/uid_map": NAMESPACED_MAP, "/proc/sys/kernel/overflowuid": "65534\n" })
const rootInode = { uid: 65534, dev: 64769n, ino: 2n }
const ROOT_ENTRY = JSON.stringify([["/", "64769:2"]])

// Security contract (senpi#5334): an overflow-owned ancestor is root only with every fact below; each other row stays refused.
test.each([
  ["namespaced, overflow uid, attested path and inode", sandboxed, ROOT_ENTRY, "/", rootInode, true],
  ["another user's directory (never attested)", sandboxed, ROOT_ENTRY, "/", { ...rootInode, ino: 3n }, false],
  [
    "an attested inode reached under another path (overlay inode reuse)",
    sandboxed,
    ROOT_ENTRY,
    "/srv",
    rootInode,
    false,
  ],
  ["same inode number on another device", sandboxed, ROOT_ENTRY, "/", { ...rootInode, dev: 46n }, false],
  ["a mapped uid that is not the overflow uid", sandboxed, ROOT_ENTRY, "/", { ...rootInode, uid: 1001 }, false],
  [
    "the initial namespace",
    proc({ "/proc/self/uid_map": INITIAL_MAP, "/proc/sys/kernel/overflowuid": "65534" }),
    ROOT_ENTRY,
    "/",
    rootInode,
    false,
  ],
  ["an unreadable uid map", proc({ "/proc/sys/kernel/overflowuid": "65534" }), ROOT_ENTRY, "/", rootInode, false],
  ["an unreadable overflow uid", proc({ "/proc/self/uid_map": NAMESPACED_MAP }), ROOT_ENTRY, "/", rootInode, false],
  [
    "a malformed entry poisons the whole value",
    sandboxed,
    JSON.stringify([
      ["/", "64769:2"],
      ["/home", "x"],
    ]),
    "/",
    rootInode,
    false,
  ],
  ["a relative path entry", sandboxed, JSON.stringify([["home", "64769:2"]]), "home", rootInode, false],
  ["a trailing-slash path entry", sandboxed, JSON.stringify([["/home/", "64769:2"]]), "/home/", rootInode, false],
  [
    "more entries than the cap",
    sandboxed,
    JSON.stringify(Array.from({ length: 65 }, () => ["/", "64769:2"])),
    "/",
    rootInode,
    false,
  ],
  ["the old comma format", sandboxed, "64769:2", "/", rootInode, false],
  ["no attestation", sandboxed, undefined, "/", rootInode, false],
] as const)(
  "#given %s #when the ancestor is judged #then root equivalence matches the table",
  (_name, read, value, path, stat, expected) => {
    const view = readUsernsView(value === undefined ? {} : { [USERNS_ROOTS_ENV]: value }, read)
    expect(attestedOverflowRoot(view, path, stat)).toBe(expected)
  },
)

test.skipIf(process.platform !== "linux")(
  "#given the launcher in the initial namespace #when it attests a path #then it lists root-owned ancestors by path and nothing user-owned",
  () => {
    const root = lstatSync("/", { bigint: true })
    const home = process.env.HOME ?? "/"
    const homeStat = lstatSync(home, { bigint: true })
    const attested = JSON.parse(
      attestUsernsRoots([`${home}/.omo/engine-trust`], proc({ "/proc/self/uid_map": INITIAL_MAP })) ?? "[]",
    ) as [string, string][]
    // omo 원본은 `/`가 root 소유라고 가정한다. sandbox 안(예: bwrap `--tmpfs /`)에서는 `/`가 사용자 소유이다. 그때는 `home`과 같은 규칙으로
    // 목록에 없어야 한다.
    if (root.uid === 0n) expect(attested).toContainEqual(["/", `${root.dev}:${root.ino}`])
    else expect(attested.map(([path]) => path)).not.toContain("/")
    if (homeStat.uid !== 0n) expect(attested.map(([path]) => path)).not.toContain(home)
  },
)

test("#given a launcher that is itself in a user namespace #when it attests #then it attests nothing", () => {
  expect(attestUsernsRoots(["/"], sandboxed)).toBeUndefined()
})

test("#given an inherited trust marker #when its paths are read #then the generation file and both defaults are attested candidates", () => {
  const marker = JSON.stringify({
    v: 1,
    file: "/var/tmp/omo-engine-trust-a/g.pem",
    defaults: { file: "/var/tmp/d/empty.pem", dir: "/var/tmp/d/empty.d" },
  })
  expect(inheritedTrustPaths(marker)).toEqual([
    "/var/tmp/omo-engine-trust-a/g.pem",
    "/var/tmp/d/empty.pem",
    "/var/tmp/d/empty.d",
  ])
  expect(inheritedTrustPaths("not json")).toEqual([])
  expect(inheritedTrustPaths(undefined)).toEqual([])
})
