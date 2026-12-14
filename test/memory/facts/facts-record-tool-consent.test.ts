import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { proposalId } from "../../../src/memory/core/provenance/claim"
import type { FactsPayload } from "../../../src/memory/core/facts/extraction"

import { createFactsRecordTool, payloadExchanges } from "../../../src/memory/facts/facts-record-tool"

describe("facts record tool consent", () => {
  test("#given the #10488 flip: a 'user decided' fact quoting the agent's suggestion #when recorded #then it is stored as an agent suggestion", async () => {
    const root = await mkdtemp(join(tmpdir(), "facts-record-tool-"))
    try {
      const path = join(root, "extraction.jsonl")
      await Bun.write(path, "")
      const tool = createFactsRecordTool({
        exchanges: [
          { proposal: "I suggest removing plugins X and Y.", reply: "yes delete it" },
          { proposal: "Anything else?", reply: "Review the plugins and tell me which look unused." },
        ],
        extractionPath: path,
      })

      await tool.execute({
        scope: "project",
        text: "User agreed to remove plugins X and Y.",
        date: "2026-10-18",
        source: "user",
        user_quote: "remove plugins X and Y",
      })
      await tool.execute({
        scope: "project",
        text: "User wants an unused-plugin review.",
        date: "2026-10-18",
        source: "user",
        user_quote: "yes delete it",
      })
      await tool.execute({
        scope: "project",
        text: "User wants an unused-plugin review.",
        date: "2026-10-18",
        source: "user",
        user_quote: "Review the plugins and tell me which look unused.",
      })
      await tool.execute({
        scope: "project",
        text: "User asked which plugins look unused.",
        date: "2026-10-18",
        source: "user",
        user_quote: "tell me which look unused",
      })

      const [flip, real, wholeNotConsent, partial] = (await readFile(path, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
      expect(wholeNotConsent.receipt).toEqual({ source: "agent", downgraded: true })
      expect(flip.receipt).toEqual({ source: "agent", downgraded: true })
      expect(partial.receipt).toEqual({ source: "agent", downgraded: true })
      expect(real.receipt).toEqual({
        source: "user",
        userQuote: "yes delete it",
        approves: proposalId("I suggest removing plugins X and Y."),
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe("payload consent exchanges", () => {
  const line = (kind: "user" | "assistant" | "reasoning", text: string, id: string) => ({
    kind,
    text,
    captured_at: "2026-10-19T00:00:00.000Z",
    source_line_id: id,
    source_message_id: id,
  })
  const payload = (items: readonly ReturnType<typeof line>[]): FactsPayload => ({
    version: 1,
    identity: "i",
    today: "2026-10-19",
    knownPeople: [],
    primaryHuman: { slug: "human", aliases: [] },
    entries: [
      {
        version: 1,
        identity: "i",
        sessionId: "s",
        conversationId: "s",
        enqueuedAt: "2026-10-19T00:00:00.000Z",
        range: { start_message_id: "a", end_message_id: "z", start_line: 0, end_snapshot_line: 0 },
        entries: items,
      },
    ],
  })

  test("#given a user reply right after an assistant proposal #when exchanges are read #then that pair is the only consent candidate", () => {
    expect(
      payloadExchanges(
        payload([
          line("user", "ok", "1"),
          line("assistant", "Shall I delete plugin X?", "2"),
          line("reasoning", "thinking", "3"),
          line("user", "yes delete it", "4"),
          line("user", "ok", "5"),
        ]),
      ),
    ).toEqual([{ proposal: "Shall I delete plugin X?", reply: "yes delete it" }])
  })

  test("#given a queue entry that starts with the user's reply #when its lead is the assistant proposal #then the reply pairs with it", () => {
    const withLead = (
      lead: ReturnType<typeof line> | undefined,
      items: readonly ReturnType<typeof line>[],
    ): FactsPayload => {
      const base = payload(items)
      const [only] = base.entries
      if (only === undefined) throw new Error("no entry")
      return { ...base, entries: [lead === undefined ? only : { ...only, lead }] }
    }
    expect(
      payloadExchanges(withLead(line("assistant", "Shall I delete plugin X?", "0"), [line("user", "ok", "1")])),
    ).toEqual([{ proposal: "Shall I delete plugin X?", reply: "ok" }])
    expect(payloadExchanges(withLead(line("user", "", "0"), [line("user", "ok", "1")]))).toEqual([])
    expect(payloadExchanges(withLead(undefined, [line("user", "ok", "1")]))).toEqual([])
    expect(
      payloadExchanges(payload([line("assistant", "Shall I?", "1"), line("user", "", "2"), line("user", "ok", "3")])),
    ).toEqual([])
  })
})
