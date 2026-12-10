import { execFileSync } from "node:child_process"
import { createRequire } from "node:module"

export class AstGrepBinaryError extends Error {
  override readonly name = "AstGrepBinaryError"
}

type CliResolver = { readonly resolveBinaryPath: () => string | null }

const VERSION_PROBE_TIMEOUT_MS = 5_000
let resolved: string | undefined

function locateNativeBinary(): string | null {
  // @ast-grep/cli ships its native binary in a per-platform optional dependency and finds it with this resolver. Its
  // postinstall step, which would copy the binary over the package's own `ast-grep` shim, is skipped by package managers
  // that block install scripts, so the plugin asks the resolver for the native path instead of running the shim.
  const require = createRequire(import.meta.url)
  try {
    return (require("@ast-grep/cli/postinstall.js") as CliResolver).resolveBinaryPath()
  } catch {
    return null
  }
}

/**
 * The absolute path of the ast-grep binary from the @ast-grep/cli dependency. It never looks up `sg` on PATH: on Linux
 * that name usually belongs to shadow-utils.
 */
export function resolveAstGrepBinary(): string {
  if (resolved) return resolved
  const path = locateNativeBinary()
  if (!path) {
    throw new AstGrepBinaryError(
      `ast-grep binary not found: the @ast-grep/cli dependency has no native binary for ${process.platform}-${process.arch}. ` +
        "Reinstall opencode-omo-plugin with optional dependencies enabled.",
    )
  }
  let version: string
  try {
    version = execFileSync(path, ["--version"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: VERSION_PROBE_TIMEOUT_MS, windowsHide: true,
    })
  } catch (error) {
    throw new AstGrepBinaryError(`ast-grep binary at ${path} could not run: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!version.toLowerCase().includes("ast-grep")) {
    throw new AstGrepBinaryError(`ast-grep binary at ${path} did not report an ast-grep version`)
  }
  resolved = path
  return path
}
