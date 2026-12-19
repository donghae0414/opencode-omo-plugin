// ModelSlots의 park/unpark 규칙을 본다. omo packages/senpi-task/src/manager/concurrency.test.ts (oh-my-openagent 26b30fd7af)의
// "lease parking" 시험과 같은 경우이다. 어댑터에서는 부모가 unpark를 부르는 때를 밖에서 볼 수 없으므로 slot 단위에서 본다.
import { expect, test } from "bun:test"
import { ModelSlots } from "../../../src/workflow/adapter/admission"
import type { TaskRecord } from "../../../src/workflow/engine/state"

// ModelSlots는 기록의 task_id와 model만 읽는다.
const task = (id: string) => ({ task_id: id, model: "test/model" }) as TaskRecord

test("#given a parked parent waiting to resume and a later queued W #when the child's slot frees #then the parent gets it before W", async () => {
  const slots = new ModelSlots(1)
  slots.reserve(task("parent"))
  slots.enqueue(task("child"))
  const parked = slots.park("parent")
  expect(parked?.next?.task_id).toBe("child")
  const resumed = slots.unpark(parked?.slot, new AbortController().signal)
  slots.enqueue(task("W"))

  expect(slots.release("child")).toBeUndefined()
  await resumed
  expect(slots.position(task("W"))).toBe(1)
  expect(slots.release("parent")?.task_id).toBe("W")
})

test("#given a parked parent waiting to resume #when its signal aborts #then the parked slot is dropped and the free slot goes to the queue", async () => {
  const slots = new ModelSlots(1)
  slots.reserve(task("parent"))
  const parked = slots.park("parent")
  slots.reserve(task("child"))
  const controller = new AbortController()
  const resumed = slots.unpark(parked?.slot, controller.signal)
  controller.abort()
  slots.enqueue(task("W"))

  expect(slots.release("child")?.task_id).toBe("W")
  await resumed
})
