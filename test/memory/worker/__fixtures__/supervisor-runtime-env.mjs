// senpi omo-senpi `components/memory/worker/__fixtures__/supervisor-runtime-env.mjs`(oh-my-openagent ceec5ecc4b)를 이식했다.
import { writeFileSync } from "node:fs"
import { join } from "node:path"

writeFileSync(join(process.argv[2], "runtime-mode"), process.env.BUN_BE_BUN ?? "unset")
