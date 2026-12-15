import { describe, expect, test } from "bun:test"
// oh-my-openagent 4cda6c98f2까지의 수정(608ef68454)을 반영했다.
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"


import { createFactsRecordTool } from "../../../src/memory/facts/facts-record-tool"

describe("facts record tool", () => {
  test("#given a one-record budget #when calls race #then the count is reserved before append", async () => {
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const failures: string[] = []
      const tool = createFactsRecordTool({
        exchanges: [],
        extractionPath: path,
        maxRecords: 1,
        onFailure: (reason) => failures.push(reason),
      })
      const record = { scope: "project" as const, text: "fact", date: "2026-08-10" }
      const results = await Promise.all([tool.execute(record), tool.execute(record)])
      expect(results.filter((result) => result.isError === true)).toHaveLength(1)
      expect(failures).toHaveLength(1)
      expect((await readFile(path, "utf8")).trim().split("\n")).toHaveLength(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given an exact JSONL byte budget #when two calls race #then only one reserves space and any rejection invalidates the run", async () => {
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const record = { scope: "project" as const, text: "é🌍", date: "2026-08-10" }
      const line = `${JSON.stringify({ ...record, receipt: { source: "inferred" } })}\n`
      const failures: string[] = []
      const tool = createFactsRecordTool({
        exchanges: [],
        extractionPath: path,
        maxBytes: Buffer.byteLength(line),
        onFailure: (reason) => failures.push(reason),
      })
      const results = await Promise.all([tool.execute(record), tool.execute(record)])
      expect(results.filter((result) => result.isError === true)).toHaveLength(1)
      expect(failures).toHaveLength(1)
      expect(await readFile(path, "utf8")).toBe(line)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given a bounded extraction append error #when recording fails #then the owner is notified instead of treating a prefix as success", async () => {
    const failures: string[] = []
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const tool = createFactsRecordTool({
        exchanges: [],
        extractionPath: root,
        onFailure: (reason) => failures.push(reason),
      })
      expect((await tool.execute({ scope: "project", text: "fact", date: "2026-08-10" })).isError).toBe(true)
      expect(failures).toHaveLength(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given the registered record_fact schema #when inspected #then it is a top-level object for provider tool contracts", () => {
    // given
    const tool = createFactsRecordTool({ exchanges: [], extractionPath: "/tmp/facts-record-tool-test.jsonl" })

    // when / then
    expect(tool.parameters.type).toBe("object")
    expect("anyOf" in tool.parameters).toBe(false)
  })

  test("#given malformed records #when the tool is called #then it returns errors and appends nothing", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "seed\n")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })

      // when
      const malformed = JSON.parse(
        '[{"scope":"project","text":"missing"},{"scope":"other","text":"bad","date":"2026-08-10"},{"scope":"person","person":"bad","text":"bad","date":"2026-08-10"}]',
      )
      const results = await Promise.all([
        tool.execute(malformed[0]),
        tool.execute(malformed[1]),
        tool.execute(malformed[2]),
      ])

      // then
      expect(results.every((result) => result.isError === true)).toBe(true)
      expect(await readFile(path, "utf8")).toBe("seed\n")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given valid person and project records #when recorded in order #then exact JSONL lines are appended", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })

      // when
      await tool.execute({
        scope: "person",
        person: { name: "Mina", aliases: ["Min"] },
        text: "Mina prefers Bun.",
        date: "2026-08-10",
      })
      await tool.execute({ scope: "project", text: "The project uses Bun.", date: "2026-08-10" })

      // then
      expect(await readFile(path, "utf8")).toBe(
        '{"scope":"person","person":{"name":"Mina","aliases":["Min"]},"text":"Mina prefers Bun.","date":"2026-08-10","receipt":{"source":"inferred"}}\n' +
          '{"scope":"project","text":"The project uses Bun.","date":"2026-08-10","receipt":{"source":"inferred"}}\n',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given a project fact whose optional person is an empty placeholder #when recorded #then it is kept without the person (#10918)", async () => {
    // given: GPT-family models fill the optional person field on project facts.
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })

      // when
      const result = await tool.execute({
        scope: "project",
        person: { name: "", aliases: [] },
        text: "The office uses rhwp for HWP files.",
        date: "2026-10-22",
      })

      // then
      expect(result.isError).toBe(false)
      expect(await readFile(path, "utf8")).toBe(
        '{"scope":"project","text":"The office uses rhwp for HWP files.","date":"2026-10-22","receipt":{"source":"inferred"}}\n',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given a model that repeats a rejected call verbatim #when it keeps calling #then the run ends after the repeat and keeps the facts already recorded (#10918)", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })
      await tool.execute({ scope: "project", text: "The project uses Bun.", date: "2026-10-22" })
      const rejected = {
        scope: "project" as const,
        person: { name: "Mina", aliases: [] },
        text: "Mina reviews releases.",
        date: "2026-10-22",
      }

      // when: a model that never changes its arguments, stopped by the runner only at terminate.
      const results = []
      for (let call = 0; call < 50; call += 1) {
        const result = await tool.execute(rejected)
        results.push(result)
        if (result.terminate === true) break
      }

      // then
      expect(results).toHaveLength(2)
      expect(results[0]?.isError).toBe(true)
      expect(results[0]?.terminate).toBeUndefined()
      expect(results[1]?.isError).toBe(true)
      expect(results[1]?.terminate).toBe(true)
      expect((await tool.execute({ scope: "project", text: "late", date: "2026-10-22" })).terminate).toBe(true)
      expect(await readFile(path, "utf8")).toBe(
        '{"scope":"project","text":"The project uses Bun.","date":"2026-10-22","receipt":{"source":"inferred"}}\n',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given a rejected call #when the model resends it with its keys reordered #then it counts as the same call and the run ends (#10929)", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })
      const first = await tool.execute({
        scope: "project",
        person: { name: "Mina", aliases: [] },
        text: "Mina reviews releases.",
        date: "2026-10-22",
      })

      // when: the same arguments, every object's keys in another order
      const resend = await tool.execute({
        date: "2026-10-22",
        text: "Mina reviews releases.",
        person: { aliases: [], name: "Mina" },
        scope: "project",
      })

      // then
      expect(first.isError).toBe(true)
      expect(first.terminate).toBeUndefined()
      expect(resend.isError).toBe(true)
      expect(resend.terminate).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("#given an inactive facts run #when a late call arrives #then it returns an error without appending", async () => {
    // given
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({ exchanges: [], extractionPath: path })
      tool.deactivate()

      // when
      const result = await tool.execute({ scope: "project", text: "late", date: "2026-08-10" })

      // then
      expect(result.isError).toBe(true)
      expect(await readFile(path, "utf8")).toBe("")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })


})
