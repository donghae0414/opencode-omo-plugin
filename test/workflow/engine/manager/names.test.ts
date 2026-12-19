// omo packages/senpi-task/src/manager/names.test.ts (oh-my-openagent 26b30fd7af)에서 옮겼다. release 테스트는 release를 옮기지 않아서 뺐다.
import { describe, expect, test } from "bun:test"

import { NameRegistry } from "../../../../src/workflow/engine/manager/names"

describe("NameRegistry", () => {
  test("#given a fresh name #when registered #then it is used verbatim with no warning", () => {
    // given
    const registry = new NameRegistry()

    // when
    const result = registry.register("parent-a", "reviewer")

    // then
    expect(result.name).toBe("reviewer")
    expect(result.warning).toBeUndefined()
  })

  test("#given a colliding name in the same parent #when registered #then a -2 suffix and a warning are returned", () => {
    // given
    const registry = new NameRegistry()
    registry.register("parent-a", "reviewer")

    // when
    const result = registry.register("parent-a", "reviewer")

    // then
    expect(result.name).toBe("reviewer-2")
    expect(result.warning).toContain("reviewer")
  })

  test("#given two prior collisions #when registered again #then the suffix increments to -3", () => {
    // given
    const registry = new NameRegistry()
    registry.register("parent-a", "reviewer")
    registry.register("parent-a", "reviewer")

    // when
    const result = registry.register("parent-a", "reviewer")

    // then
    expect(result.name).toBe("reviewer-3")
  })

  test("#given the same name under a different parent #when registered #then there is no collision", () => {
    // given
    const registry = new NameRegistry()
    registry.register("parent-a", "reviewer")

    // when
    const result = registry.register("parent-b", "reviewer")

    // then
    expect(result.name).toBe("reviewer")
    expect(result.warning).toBeUndefined()
  })

  test("#given no requested name #when registered #then an auto name is generated and reserved", () => {
    // given
    const registry = new NameRegistry()

    // when
    const first = registry.register("parent-a", undefined, "st_00000001")
    const second = registry.register("parent-a", undefined, "st_00000002")

    // then
    expect(first.name).not.toBe(second.name)
  })
})
