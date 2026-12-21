// Rotas do card "Loop de revisão" (página Revisões): o status do loop e as últimas rodadas, lidos de
// `<work>/review-loop/` (status.json e rounds.jsonl, gravados por `hades review --loop`); a validação dos argumentos de
// quem inicia o loop pelo painel (a mesma `parseLoopArgs` da CLI), a simulação (`--dry-run`) e o pedido de parada.
// O loop em si é sempre a CLI: iniciar é a ação `review-loop` do POST /api/action (um job, como as revisões avulsas).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultEveryMin } from "../commands/review-loop.ts";
import { stateDirFor } from "../commands/review-record.ts";
import { run } from "../lib/proc.ts";
import { LoopArgError, type LoopOptions, parseLoopArgs } from "../lib/review-loop.ts";
import { loopRunning, readStatus } from "../lib/review-loop-store.ts";
import { instanceEnv } from "../lib/systemd-run-env.ts";
import type { PanelEnv } from "./env.ts";
import { exec } from "./exec.ts";
import { BadRequest } from "./http.ts";

type Dict = Record<string, unknown>;

const ROUNDS_MAX = 20;
const GIT_TIMEOUT_MS = 10_000;
const GITHUB_REMOTE = /github\.com[:/]([^/]+)\/([^/.]+)/;
const isRecord = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);

/** A rodada do `rounds.jsonl` pronta para a tela; linha cortada ou fora do formato é ignorada. */
export function roundView(line: string): Dict | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(line);
  } catch {
    return undefined; // última linha cortada por uma queda: o resto do arquivo segue valendo
  }
  if (!isRecord(doc) || typeof doc.id !== "string" || typeof doc.round !== "number" || typeof doc.startedAt !== "string") return undefined;
  const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    id: doc.id, round: doc.round, startedAt: doc.startedAt, outcome: typeof doc.outcome === "string" ? doc.outcome : "?",
    reviewed: count(doc.reviewed), skipped: count(doc.skipped), costUsd: num(doc.costUsd), tokens: num(doc.tokens),
    usage: isRecord(doc.usage) ? doc.usage : {},
  };
}

/** A pasta `review-loop/` do repositório do clone; sem remote do GitHub, undefined. Não cria nada. */
export function loopDirOf(worktree: string): string | undefined {
  const url = run("git", ["-C", worktree, "config", "--get", "remote.origin.url"], { timeoutMs: GIT_TIMEOUT_MS }).stdout.trim();
  const m = GITHUB_REMOTE.exec(url);
  return m === null ? undefined : join(dirname(stateDirFor(m[1] ?? "", m[2] ?? "")), "review-loop");
}

const loopActive = (dir: string | undefined): boolean => dir !== undefined && existsSync(join(dir, "loop.flock")) && loopRunning(dir);

/** Status do loop do repositório do worktree e as últimas rodadas (mais recente primeiro). */
export function reviewsLoopOverview(worktree: string): Dict {
  const dir = loopDirOf(worktree);
  const none: Dict = { active: false, status: null, rounds: [] };
  if (dir === undefined || !existsSync(dir)) return none;
  const status = readStatus(dir);
  const file = join(dir, "rounds.jsonl");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((l) => l !== "") : [];
  const rounds = lines.slice(-ROUNDS_MAX * 2).flatMap((l): Dict[] => {
    const view = roundView(l);
    return view === undefined ? [] : [view];
  }).slice(-ROUNDS_MAX).reverse();
  const active = loopActive(dir);
  // o serializador do painel não descarta `undefined`: campo ausente vai como null; `args` só quando o status o tem
  // (loop iniciado antes dele não tem, e o painel gpui compara a resposta sem ele)
  const view = status === undefined ? null : {
    state: status.state, pid: status.pid, since: status.since, round: status.round, nextAt: status.nextAt ?? null, reason: status.reason ?? null,
    ...(status.args === undefined ? {} : { args: status.args }),
  };
  return { active, status: view, rounds };
}

// ------------------------------------------------------------------ iniciar, simular e parar

const ARGS_MAX = 64;
const ARG_LEN_MAX = 500;
const DRY_RUN_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 20_000;
const OUTPUT_MAX = 20_000;

export interface LoopLaunch {
  /** Argumentos depois de `hades review --loop`, com `--wt` sempre presente (o job não roda dentro do clone). */
  args: string[];
  /** Clone em que o loop roda (o `--wt` pedido ou o worktree do painel). */
  wt: string;
  /** Opções que alteram o que acontece no GitHub, para o título do job. */
  post: boolean;
}

/**
 * Valida o corpo `{ args: string[] }` com a mesma `parseLoopArgs` da CLI (a mensagem de erro é a dela) e completa o `--wt`.
 * `--loop` e `--dry-run` não entram em `args`: quem chama diz se é simulação. Recusa se já há loop vivo no repositório.
 */
export function loopLaunch(body: Dict, worktree: string, opts: { dryRun: boolean; now?: Date; everyMin?: number }): LoopLaunch {
  const raw = body.args ?? [];
  if (!Array.isArray(raw) || raw.length > ARGS_MAX || !raw.every((a): a is string => typeof a === "string" && a.length <= ARG_LEN_MAX && !/[\0\n\r]/.test(a))) {
    throw new BadRequest(`args: lista de até ${ARGS_MAX} textos de uma linha`);
  }
  if (raw.includes("--loop") || raw.some((a) => a === "--dry-run" || a.startsWith("--dry-run="))) throw new BadRequest("args: --loop e --dry-run não vão na lista (use Simular)");
  const now = opts.now ?? new Date();
  let parsed: LoopOptions;
  try {
    parsed = parseLoopArgs(raw, now, -now.getTimezoneOffset(), opts.everyMin ?? defaultEveryMin());
  } catch (error) {
    if (error instanceof LoopArgError) throw new BadRequest(error.message);
    throw error;
  }
  const wt = parsed.wt ?? worktree;
  if (!existsSync(wt) || !statSync(wt).isDirectory()) throw new BadRequest(`--wt: '${wt}' não é uma pasta`);
  if (!opts.dryRun && loopActive(loopDirOf(wt))) throw new BadRequest("já há um loop de revisão rodando neste repositório: pare-o antes de iniciar outro");
  return { args: parsed.wt === undefined ? [...raw, "--wt", worktree] : raw, wt, post: parsed.post };
}

const clip = (text: string): string => (text.length > OUTPUT_MAX ? `…${text.slice(-OUTPUT_MAX)}` : text);

export interface ReviewsLoop {
  overview(): Dict;
  defaults(): Dict;
  dryRun(body: Dict): Promise<Dict>;
  stop(): Promise<Dict>;
}

export function createReviewsLoop(env: PanelEnv): ReviewsLoop {
  const cli = (...args: string[]): string[] => [process.execPath, join(env.skillDir, "src", "cli.ts"), ...args];
  const procEnv = (): Record<string, string | undefined> => ({ ...process.env, ...Object.fromEntries(instanceEnv(env)) });
  return {
    overview: () => reviewsLoopOverview(env.worktree),
    defaults: () => ({ everyMin: defaultEveryMin(), worktree: env.worktree }),
    // a simulação roda em primeiro plano (só busca as PRs e imprime o plano): a saída volta na resposta, com o código
    async dryRun(body) {
      const { args } = loopLaunch(body, env.worktree, { dryRun: true });
      const r = await exec(cli("review", "--loop", ...args, "--dry-run"), { timeoutMs: DRY_RUN_TIMEOUT_MS, env: procEnv(), cwd: env.worktree });
      const output = clip(`${r.stdout}${r.stderr}`.trim());
      return { rc: r.timedOut ? null : r.status, timedOut: r.timedOut, output, command: ["hades", "review", "--loop", ...args, "--dry-run"] };
    },
    async stop() {
      const r = await exec(cli("review", "loop", "stop", "--wt", env.worktree), { timeoutMs: STOP_TIMEOUT_MS, env: procEnv(), cwd: env.worktree });
      if (r.status !== 0) throw new BadRequest(clip(`${r.stderr}${r.stdout}`.trim()) || `hades review loop stop saiu com ${r.status}`);
      return { ok: true, output: r.stdout.trim() };
    },
  };
}
