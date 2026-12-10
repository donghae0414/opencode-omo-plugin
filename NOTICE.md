# Third-party notices

This package contains or is derived from the following third-party work, each used under its upstream license.

## opencode-todo-goal

Copyright (c) 2026 Dongwuk Yang. MIT License. Upstream v0.2.0 (commit 3291146): the todo and goal plugin this package grew from.

## senpi

Copyright (c) 2025 Mario Zechner (upstream pi-mono), Copyright (c) 2026 Yeongyu Kim and senpi contributors. MIT License. Upstream commit fd94da8ccd: todo tool prompt, schema, input normalization, fuzzy matching, Ask/Now/Next format, first-turn reminder, `/todo` command, and goal prompts and rules.

## pi-todotools

Copyright (c) 2026 Yeongyu Kim. MIT License. Upstream commit 0cfa96b.

## oh-my-pi todo port (carried by pi-todotools and senpi)

Copyright (c) 2025 Mario Zechner, Copyright (c) 2025-2026 Can Bölük. MIT License.

## senpi explore prompt (Sustainable Use License 1.0)

Copyright (c) Yeongyu Kim and senpi contributors. Sustainable Use License 1.0, not MIT: see [LICENSES/SUL-1.0.md](LICENSES/SUL-1.0.md). Upstream code-yeongyu/oh-my-openagent commit 3979885dd1, `packages/senpi-task/src/agents/builtin/explore.ts`: the explore agent description and prompt in `src/explore/prompt.ts`, the only file of this package under that license. Modified: tool names adapted to opencode, and the LSP lines built from the registered tools.

## lsp-tools-mcp

Copyright (c) 2026 Yeongyu Kim. MIT License. Upstream code-yeongyu/lsp-tools-mcp commit 9cc6f75: the LSP client, server manager, server definitions and the four tools in `src/lsp/`. Adapted: native opencode tools instead of MCP, servers from the opencode config `lsp` key, no Cargo workspace detection, rename or status tools, and no process signal handlers. lsp-tools-mcp itself includes code adapted from codex-lsp and pi-lsp-client.

## opencode

Copyright (c) 2025 opencode. MIT License. Upstream commit 133aa05, for ported goal command parsing helpers.
