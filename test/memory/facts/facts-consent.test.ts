import { describe, expect, test } from "bun:test"
import { proposalId } from "../../../src/memory/core/provenance/claim"
import type { FactsQueueEntry } from "../../../src/memory/core/facts/schema"
import type { TranscriptEntry } from "../../../src/memory/core/journal/entries"
import { TranscriptJournal } from "../../../src/memory/core/journal/store"
import { mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { launchFactsRun } from "../../../src/memory/facts/facts-launch"
import { factsPrompt } from "../../../src/memory/facts/facts-oversized-budget"
import { FACTS_RECORD_TOOL_NAME } from "../../../src/memory/facts/facts-record-tool"
import { createMemoryFactsWiring } from "../../../src/memory/facts/facts-wiring"
import { findTool, fixture } from "./facts-runner.test-support"
import { writeRunJsonAtomic } from "../../../src/memory/worker/run-artifacts"

// #10488 / #10498 end to end through the real facts path: raw session entries (including a real image-only user message)
// go through the transcript journal and the facts wiring exactly as two settles do; only the SECOND queue entry (the one
// holding the user's reply) reaches the extractor, as it does once the first was consumed; the facts child records the
// decision through the real record_fact tool. Only the model's turn is scripted.

const PROPOSAL = "Shall I delete plugin X?"
type RawMessage = { readonly role: "user" | "assistant"; readonly content: readonly Record<string, unknown>[] }
const text = (role: RawMessage["role"], value: string): RawMessage => ({
  role,
  content: [{ type: "text", text: value }],
})
const imageOnly: RawMessage = {
  role: "user",
  content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
}

const prompts: string[] = []

async function recordedReceipt(
  after: readonly RawMessage[],
  quote: string,
  options: { readonly now?: () => Date } = {},
): Promise<unknown> {
  const { root, identity, queue } = await fixture()
  const conversation = "conv-consent"
  const facts = createMemoryFactsWiring({
    identity: identity.id,
    identityPaths: identity.paths,
    factsEnabled: () => true,
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const branch: TranscriptEntry[] = []
  const settle = async (messages: readonly RawMessage[]): Promise<void> => {
    for (const message of messages) {
      const id = `e${branch.length + 1}`
      branch.push({
        kind: message.role,
        text: message.content.flatMap((part) => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join(""),
        captured_at: "2026-10-19T00:00:00.000Z",
        source_line_id: `${id}:${message.role}`,
        source_message_id: id,
      })
    }
    await new TranscriptJournal({ journalDir: join(identity.paths.transcripts, conversation) }).append(branch)
    await facts.enqueueSettled(conversation)
  }
  await settle([text("user", "Clean up the plugins."), text("assistant", PROPOSAL)])
  await settle([...after, text("assistant", "Done.")])
  const pending = (await queue.listPending()).filter((entry: FactsQueueEntry) => entry.conversationId === conversation)
  expect(pending).toHaveLength(2)
  // The reply entry is identified by carrying the lead (the proposal its first message answered):
  // listPending's order is filename-lexicographic, and its same-millisecond tiebreak (the end
  // message id hash) can put the reply entry before the proposal entry, so an index cannot
  // identify it (#15707).
  const replyEntries = pending.filter((entry: FactsQueueEntry) => entry.lead !== undefined)
  expect(replyEntries).toHaveLength(1)
  const replyEntry = replyEntries[0]
  if (replyEntry === undefined) throw new Error("no reply entry")
  return launchAndRead(
    {
      version: 1,
      identity: identity.id,
      today: "2026-10-19",
      entries: [replyEntry],
      knownPeople: [],
      primaryHuman: { slug: "human", aliases: [] },
    },
    quote,
    root,
  )
}

async function launchAndRead(
  payload: Parameters<typeof launchFactsRun>[0]["payload"],
  quote: string,
  root: string,
): Promise<unknown> {
  const runId = "facts-consent"
  const runDir = join(root, runId)
  await mkdir(runDir)
  await writeRunJsonAtomic(join(runDir, "ledger.json"), { version: 1, runId, kind: "facts" })
  await launchFactsRun({
    runId,
    runDir,
    payload,
    model: "omo-mock/mock-1",
    deadlineMs: 10_000,
    signal: new AbortController().signal,
    launch: async (input) => {
      prompts.push(factsPrompt(input.payloadText))
      const recordFact = findTool(input, FACTS_RECORD_TOOL_NAME)
      await recordFact.execute({
        scope: "project",
        text: "The user approved deleting plugin X.",
        date: "2026-10-19",
        source: "user",
        user_quote: quote,
      })
      return { status: "completed" }
    },
  })
  const [record] = (await readFile(join(runDir, "extraction.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((text) => JSON.parse(text) as { readonly receipt?: unknown })
  return record?.receipt
}

describe("facts consent end to end", () => {
  test("#given a deletion proposal #when the user replies 'yes delete it' in the next turn #then the recorded fact carries a user receipt naming that proposal", async () => {
    expect(await recordedReceipt([text("user", "yes delete it")], "yes delete it")).toEqual({
      source: "user",
      userQuote: "yes delete it",
      approves: proposalId(PROPOSAL),
    })
  }, 30_000)

  test("#given a queue entry with a lead #when the facts child is prompted #then the lead never reaches the model", async () => {
    prompts.length = 0
    await recordedReceipt([text("user", "yes delete it")], "yes delete it")
    expect(prompts.length).toBeGreaterThan(0)
    expect(prompts.join("\n")).not.toContain('"lead"')
  }, 30_000)

  test("#given both settles enqueued in one clock tick #when the reply entry's queue file sorts first #then the receipt still comes from the reply entry", async () => {
    // A frozen enqueue clock makes both queue files share a timestamp, so the filename order is
    // decided by the end message id hash: the reply entry (e4) hashes below the proposal entry
    // (e2) and lands in listPending()[0] - the flipped order that used to select the wrong entry.
    expect(
      await recordedReceipt([text("user", "yes delete it")], "yes delete it", {
        now: () => new Date("2026-10-19T00:00:00.000Z"),
      }),
    ).toEqual({
      source: "user",
      userQuote: "yes delete it",
      approves: proposalId(PROPOSAL),
    })
  })

  test("#given a deletion proposal #when the user replies 'maybe' #then the fact is stored as an agent suggestion and the user must confirm", async () => {
    expect(await recordedReceipt([text("user", "maybe")], "maybe")).toEqual({ source: "agent", downgraded: true })
  }, 30_000)

  test("#given a deletion proposal #when an image-only message comes before the 'yes' #then the 'yes' no longer answers the proposal", async () => {
    expect(await recordedReceipt([imageOnly, text("user", "yes")], "yes")).toEqual({
      source: "agent",
      downgraded: true,
    })
  }, 30_000)
})
