export function reportBestEffortCleanupError(operation: string, error: unknown): void {
	if (process.env["OPENCODE_OMO_LSP_DEBUG_CLEANUP"] !== "1") return;
	const message = error instanceof Error ? error.message : String(error);
	console.error(`[opencode-omo-plugin lsp] ignored ${operation} failure during cleanup: ${message}`);
}
