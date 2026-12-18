# Saved graphs: store a definition once, re-run it by name

Read this when the user wants to KEEP a dag definition and run it again later (save it, run a saved one, re-run it by name, schedule the same graph). The graph is an asset, not a one-off. Authoring the graph itself follows `SKILL.md` and `references/planning.md`; this file covers the storage-and-rerun half.

## The shape

A stored definition is a plain dag definition JSON file named `<name>.json` in one of the library dirs. First hit wins:

1. `$OMO_DAG_LIBRARY` (multiple dirs, separated by `:`, or by `;` on Windows so drive-letter paths survive)
2. `$PWD/.omo/dags`
3. `$HOME/.omo/dags`

```json
{
  "key": "nightly-audit",
  "name": "Nightly audit",
  "nodes": [
    { "id": "audit", "category": "unspecified-low", "prompt": "TASK: Audit docs/ for stale claims. DELIVERABLE: /tmp/audit-{{key}}.md listing each stale claim with its file and line. SCOPE: read docs/ and src/; write only /tmp/audit-{{key}}.md. VERIFY: test -s /tmp/audit-{{key}}.md. STOP WHEN: the findings file is written." },
    { "id": "verify", "category": "quick", "prompt": "TASK: Verify each finding in /tmp/audit-{{key}}.md against src/. DELIVERABLE: one CONFIRMED or REFUTED line per finding, citing the src/ file and line. SCOPE: read /tmp/audit-{{key}}.md and src/; write nothing. VERIFY: every finding in the file has exactly one verdict line; a missing file is FAIL. STOP WHEN: every finding has a verdict.", "dependsOn": ["audit"] }
  ]
}
```

String values may carry placeholders, filled at load time: `{{key}}` (the final rotated key; use it in file paths so reruns never clobber each other), `{{date}}` (UTC YYYYMMDD), `{{datetime}}` (UTC YYYYMMDD-HHmmss). Node prompts must still stand alone: `dependsOn` is ordering only, so pass data between nodes through files, exactly as in any other graph. A stored prompt follows the node prompt contract in `references/planning.md` (`TASK:`, `DELIVERABLE:`, `SCOPE:`, `VERIFY:`, `STOP WHEN:`), because `workflow` `start` returns advisory `warnings` for a prompt missing its `TASK:`/`STOP WHEN` markers.

## Running it: one Code Mode program

Load the definition yourself and start it with `workflow`: read `<name>.json` from the first library dir that has it, rotate the key, fill the placeholders, then call `start`. Resolve the dir values first (`$OMO_DAG_LIBRARY` and `$HOME` through the shell, `$PWD` is the project directory) and paste them into the program:

```js
const name = "nightly-audit"
const dirs = ["/repo/.omo/dags", "/home/me/.omo/dags"]   // $OMO_DAG_LIBRARY entries first, then $PWD/.omo/dags, then $HOME/.omo/dags
let text
for (const dir of dirs) {
  try {
    text = (await tools.read({ path: `${dir}/${name}.json` })).content
    break
  } catch {}
}
if (text === undefined) throw new Error(`dag library: definition "${name}" not found. Searched: ${dirs.join(", ")}`)
const stored = JSON.parse(text)
const stamp = new Date().toISOString()
const date = stamp.slice(0, 10).replaceAll("-", "")
const datetime = `${date}-${stamp.slice(11, 19).replaceAll(":", "")}`
const key = `${stored.key}-${datetime}`
const fill = (value) =>
  typeof value === "string" ? value.replaceAll("{{key}}", key).replaceAll("{{date}}", date).replaceAll("{{datetime}}", datetime)
  : Array.isArray(value) ? value.map(fill)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, fill(entry)]))
  : value
const run = await tools.workflow({ action: "start", definition: { ...fill(stored), key } })
const result = await tools.workflow({ action: "wait", run_id: run.run_id, detach: false })
```

The name is letters, digits, dot, dash, underscore; never look up a path-shaped name. A stored definition needs a non-empty string `key` (the base idempotency key) and a non-empty `nodes` array. A refused `start` returns `{ kind: "error", error: { code, message } }` and no `run_id`: report the tool's own code and message. Where this session has no Code Mode, do the same steps with the `read` and `workflow` tools directly.

## Key rotation: the one rule that matters

The dag engine keys idempotency on `key` + graph fingerprint: re-starting the same key with the same graph REUSES the old run instead of running again. So the library treats the stored `key` as a BASE key and rotates it on every load:

- A load with no suffix makes the key `nightly-audit-<UTC YYYYMMDD-HHmmss>`: every call is a fresh run. This is the default because wanting a fresh run is the common case.
- A load with the suffix `20260818` makes the key `nightly-audit-20260818`: explicit suffix, so re-running the same logical run reuses it (idempotent recovery), while a new day gets a new run. Recovering a FAILED node inside such a run is `retry`/`amend` on that run id, not a new suffix.
- A load with the empty suffix keeps the key `nightly-audit`: full idempotency; only reach for this when reusing the previous result is exactly what you want.

## Saving a new definition

When the user asks to save the current graph: write it as `<name>.json` into `$HOME/.omo/dags` (user-level, survives cwd changes) or `<repo>/.omo/dags` (project-level, shareable through git if the team commits it), then confirm by running it once as above. Names are letters, digits, dot, dash, underscore; never save or look up a path-shaped name.
