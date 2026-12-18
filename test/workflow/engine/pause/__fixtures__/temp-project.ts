// omo packages/senpi-task/src/manager/__fixtures__/manager-fakes.ts (oh-my-openagent 26b30fd7af)의 `tempProject`, `cleanupProjects`만 옮겼다.
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const projects: string[] = []

export function tempProject(): string {
  const project = mkdtempSync(join(tmpdir(), "senpi-task-pause-"))
  projects.push(project)
  return project
}

export function cleanupProjects(): void {
  for (const project of projects.splice(0)) rmSync(project, { recursive: true, force: true })
}
