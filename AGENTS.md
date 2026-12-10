# AGENTS.md

## Harness status

- [docs/harness-status.md](docs/harness-status.md) lists every harness item (one hook, subagent, tool, command, option or TUI piece per row) with its status. Read it before picking the next item.
- Every PR updates the rows it touches there: status, PR number and implementing files, and the summary counts. A new item gets a new row in its feature's table.
- senpi text and rule comparisons stay in [docs/senpi-parity.md](docs/senpi-parity.md); a row marked `제외` must have a `skipped` entry there.

## Checks

```sh
bun test
bun run typecheck
```
