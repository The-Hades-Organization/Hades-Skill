// The Rust `minos` that `hades minos` delegates to may be older than this skill (reference/minos.md, HADES_MINOS_IMPL).
import { CLI_ERRORS } from "./human-errors-catalog.ts";
import { EXIT, die } from "./output.ts";
import { run } from "./proc.ts";

const PROBE_TIMEOUT_MS = 5000;

/**
 * Stops before delegating `open --local` to a binary that predates the option. Called without arguments, the binary
 * prints its usage and changes nothing; only a Minos usage without `--local` is proof of an old one, so any other
 * failure is left for the real call to report.
 */
export function requireOpenLocal(bin: string, args: string[]): void {
  if (args[0] !== "open" || !args.includes("--local")) return;
  const usage = run(bin, [], { timeoutMs: PROBE_TIMEOUT_MS }).stderr;
  if (!usage.includes("open <saída>") || usage.includes("--local")) return;
  die(`o binário do Minos (${bin}) é antigo e não conhece \`open --local\`; nada foi aberto`, EXIT.missingDependency, CLI_ERRORS.minosBinaryOld);
}
