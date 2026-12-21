# Saved graphs: store a definition once, re-run it by name

Read this when the user wants to KEEP a dag definition and run it again later (save it, run a saved one, re-run it by name, schedule the same graph). The graph is an asset, not a one-off. Authoring the graph itself follows `SKILL.md` and `references/planning.md`; this file covers the storage-and-rerun half.

## The shape

A stored definition is a plain dag definition JSON file named `<name>.json` in one of the library dirs. First hit wins:

1. `$OPENCODE_OMO_DAG_LIBRARY` (multiple dirs, separated by `:`, or by `;` on Windows so drive-letter paths survive)
2. `$PWD/.opencode-omo/dags`
3. `$HOME/.opencode-omo/dags`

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

This program loads the definition and starts it with `workflow`: it gets the dir values through the shell, reads `<name>.json` from the first library dir that has it, rotates the key, fills the placeholders, then calls `start`. Change only `name` and, for the key rotation below, `suffix`:

```js
const name = "nightly-audit"
const suffix = undefined   // "20260818" reuses that run; "" keeps the stored key
if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`dag library: invalid definition name "${name}" (letters, digits, dot, dash, underscore).`)
const catalog = Object.keys(tools)
if (!catalog.includes("read") || !catalog.includes("shell")) {
  throw new Error("dag library: this Code Mode has no tools.read or tools.shell (they need experimental.full_codemode). " +
    `Run this with the shell tool (it needs a POSIX shell); it prints the first ${name}.json in the lookup order ($OPENCODE_OMO_DAG_LIBRARY entries, then $PWD/.opencode-omo/dags, then $HOME/.opencode-omo/dags): ` +
    `(set -f; case "$HOME$(uname -s 2>/dev/null)" in [A-Za-z]:*|*MINGW*|*MSYS*|*CYGWIN*) IFS=';' ;; *) IFS=: ;; esac; for d in $(printf '%s' "$OPENCODE_OMO_DAG_LIBRARY") "$PWD/.opencode-omo/dags" "$HOME/.opencode-omo/dags"; do [ -n "$d" ] || continue; if [ -f "$d/${name}.json" ]; then echo "$d/${name}.json"; break; fi; done) ` +
    "Read only that file with the read tool, then use a program only for the key rotation, the placeholders and the workflow calls.")
}
const [library, pwd, home, os] = (await tools.shell({ command: 'printf "%s\\n" "$OPENCODE_OMO_DAG_LIBRARY" "$PWD" "$HOME" "$(uname -s 2>/dev/null)"' })).output.split("\n")
const separator = /^[A-Za-z]:/.test(home) || /MINGW|MSYS|CYGWIN/.test(os) ? ";" : ":"
const dirs = library.split(separator).filter((dir) => dir !== "")
if (pwd !== "") dirs.push(`${pwd}/.opencode-omo/dags`)
if (home !== "") dirs.push(`${home}/.opencode-omo/dags`)
let text
for (const dir of dirs) {
  try {
    text = (await tools.read({ path: `${dir}/${name}.json` })).content
    break
  } catch (error) {
    if (!String(error?.message).startsWith("File not found")) throw error
  }
}
if (text === undefined) throw new Error(`dag library: definition "${name}" not found. Searched: ${dirs.join(", ")}`)
const stored = JSON.parse(text)
if (typeof stored.key !== "string" || stored.key === "") throw new Error(`dag library: definition "${name}" needs a non-empty string key (the base idempotency key).`)
if (!Array.isArray(stored.nodes) || stored.nodes.length === 0) throw new Error(`dag library: definition "${name}" needs a non-empty nodes array.`)
const stamp = new Date().toISOString()
const date = stamp.slice(0, 10).replaceAll("-", "")
const datetime = `${date}-${stamp.slice(11, 19).replaceAll(":", "")}`
const key = suffix === "" ? stored.key : `${stored.key}-${suffix ?? datetime}`
const fill = (value) =>
  typeof value === "string" ? value.replaceAll("{{key}}", key).replaceAll("{{date}}", date).replaceAll("{{datetime}}", datetime)
  : Array.isArray(value) ? value.map(fill)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([field, entry]) => [field, fill(entry)]))
  : value
const run = await tools.workflow({ action: "start", definition: { ...fill(stored), key } })
const result = await tools.workflow({ action: "wait", run_id: run.run_id, detach: false })
```

The program checks the name (letters, digits, dot, dash, underscore; a path-shaped name is refused) and the stored `key` and `nodes`, and only a missing file moves the lookup to the next dir. A refused `start` returns `{ kind: "error", error: { code, message } }` and no `run_id`: report the tool's own code and message. Without `full_codemode`, Code Mode has no `tools.read` or `tools.shell`, so the program stops with that error: run the shell command it names with the `shell` tool (it prints the first hit in the same order), read only that file with the `read` tool, then run the rest of the program from `JSON.parse` on with the text you read. Never pick the dir yourself: a same-name definition in a later dir must not win. Where this session has no Code Mode, run the same shell command first with the `shell` tool, read only the file it prints with the `read` tool, then do the remaining steps with the `workflow` tool directly.

## Key rotation: the one rule that matters

The dag engine keys idempotency on `key` + graph fingerprint: re-starting the same key with the same graph REUSES the old run instead of running again. So the library treats the stored `key` as a BASE key and rotates it on every load:

- A load with no suffix (`suffix` left `undefined`) makes the key `nightly-audit-<UTC YYYYMMDD-HHmmss>`: every call is a fresh run. This is the default because wanting a fresh run is the common case.
- A load with the suffix `20260818` (`const suffix = "20260818"`) makes the key `nightly-audit-20260818`: explicit suffix, so re-running the same logical run reuses it (idempotent recovery), while a new day gets a new run. Recovering a FAILED node inside such a run is `retry`/`amend` on that run id, not a new suffix.
- A load with the empty suffix (`const suffix = ""`) keeps the key `nightly-audit`: full idempotency; only reach for this when reusing the previous result is exactly what you want.

## Saving a new definition

When the user asks to save the current graph: write it as `<name>.json` into `$HOME/.opencode-omo/dags` (user-level, survives cwd changes) or `<repo>/.opencode-omo/dags` (project-level, shareable through git if the team commits it), then confirm by running it once as above. Names are letters, digits, dot, dash, underscore; never save or look up a path-shaped name.
