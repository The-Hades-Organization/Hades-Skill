/* Regra pura do formulário "Iniciar o loop" (página Revisões): do formulário aos argumentos de `hades review --loop`, a
 * validação de cada campo e a prévia do comando. Sem DOM e sem React: o navegador carrega como script
 * (window.ReviewLoopLogic, antes das páginas) e o bun test importa o mesmo arquivo. As regras espelham `parseLoopArgs`
 * (src/lib/review-loop.ts), e o teste confere os dois lados com a mesma tabela; o servidor e a CLI validam de novo.
 * Contrato: reference/panel.md §Revisões. */

type ReviewLoopScope = "requested" | "author" | "prs";
type ReviewLoopField = "every" | "author" | "prs" | "max" | "until" | "rounds" | "note" | "wt";

interface ReviewLoopForm {
  scope: ReviewLoopScope;
  author: string;
  /** números separados por espaço ou vírgula (`#` opcional) */
  prs: string;
  every: string;
  max: string;
  until: string;
  rounds: string;
  deep: boolean;
  drafts: boolean;
  skipReviewed: boolean;
  terminals: boolean;
  post: boolean;
  note: string;
  wt: string;
}

function makeReviewLoopLogic() {
  const MAX_PR_NUMBER = 10_000_000;
  const MINUTES_PER_DAY = 1440;
  const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
  const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

  /** O formulário vazio: os padrões da CLI (escopo review-requested, publica, sem limites). */
  const initial = (): ReviewLoopForm => ({
    scope: "requested", author: "", prs: "", every: "", max: "", until: "", rounds: "",
    deep: false, drafts: false, skipReviewed: false, terminals: false, post: true, note: "", wt: "",
  });

  const prList = (text: string): string[] => text.split(/[\s,]+/).map((t) => t.replace(/^#/, "")).filter(Boolean);

  const inRange = (text: string, ceiling: number): boolean => /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= ceiling;

  function everyError(text: string): string | undefined {
    const m = /^(\d+)([mhd])$/.exec(text);
    if (m === null) return "use 30m, 2h ou 1d";
    const min = Number(m[1]) * { m: 1, h: 60, d: MINUTES_PER_DAY }[m[2] as "m" | "h" | "d"];
    return min < 1 || min > MINUTES_PER_DAY ? "entre 1m e 24h" : undefined;
  }

  function untilError(text: string): string | undefined {
    if (CLOCK.test(text)) return undefined;
    if (!/(Z|[+-]\d{2}:\d{2})$/.test(text)) return "use HH:MM ou data ISO com fuso (Z ou ±hh:mm)";
    return Number.isNaN(Date.parse(text)) ? "data inválida" : undefined;
  }

  /** Texto livre (nota, clone): uma linha, e não pode parecer outra flag (a CLI leria como valor faltando). */
  const freeTextError = (text: string): string | undefined => (/[\n\r\0]/.test(text) ? "uma linha só" : text.startsWith("--") ? "não pode começar com --" : undefined);

  /** Erros por campo, curtos e em pt-BR; vazio = pode iniciar. Campo opcional em branco não é erro. */
  function validate(f: ReviewLoopForm): Partial<Record<ReviewLoopField, string>> {
    const errors: Partial<Record<ReviewLoopField, string>> = {};
    const set = (field: ReviewLoopField, message: string | undefined): void => { if (message !== undefined) errors[field] = message; };
    const every = f.every.trim();
    if (every) set("every", everyError(every));
    if (f.scope === "author") {
      const author = f.author.trim().replace(/^@/, "");
      set("author", !author ? "informe o login" : LOGIN.test(author) ? undefined : "não é um login do GitHub");
    }
    if (f.scope === "prs") {
      const prs = prList(f.prs);
      set("prs", !prs.length ? "informe ao menos uma PR" : prs.every((p) => inRange(p, MAX_PR_NUMBER)) ? undefined : "só números de PR, separados por espaço");
    }
    const max = f.max.trim();
    if (max) set("max", inRange(max, MAX_PR_NUMBER) ? undefined : "número inteiro a partir de 1");
    const rounds = f.rounds.trim();
    if (rounds) set("rounds", inRange(rounds, MINUTES_PER_DAY) ? undefined : `de 1 a ${MINUTES_PER_DAY}`);
    const until = f.until.trim();
    if (until) set("until", untilError(until));
    const note = f.note.trim();
    if (note) set("note", freeTextError(note));
    const wt = f.wt.trim();
    if (wt) set("wt", freeTextError(wt));
    return errors;
  }

  /** Os argumentos depois de `hades review --loop`, na ordem do USAGE; só o que difere do padrão da CLI entra. */
  function argsOf(f: ReviewLoopForm): string[] {
    const args: string[] = [];
    const every = f.every.trim();
    if (every) args.push("--every", every);
    if (f.scope === "author" && f.author.trim()) args.push("--author", f.author.trim().replace(/^@/, ""));
    if (f.scope === "prs") for (const p of [...new Set(prList(f.prs))]) args.push("--pr", p);
    if (f.max.trim()) args.push("--max", f.max.trim());
    if (f.deep) args.push("--deep");
    if (f.until.trim()) args.push("--until", f.until.trim());
    if (f.rounds.trim()) args.push("--rounds", f.rounds.trim());
    // com --pr o rascunho já entra: a flag só vale nos escopos de busca
    if (f.drafts && f.scope !== "prs") args.push("--drafts");
    if (f.skipReviewed) args.push("--skip-reviewed");
    if (f.terminals) args.push("--terminals");
    if (!f.post) args.push("--no-post");
    if (f.note.trim()) args.push("--note", f.note.trim());
    if (f.wt.trim()) args.push("--wt", f.wt.trim());
    return args;
  }

  const quote = (arg: string): string => (arg === "" ? "''" : SHELL_SAFE.test(arg) ? arg : `'${arg.replaceAll("'", `'"'"'`)}'`);

  /** A linha que o dono leria no terminal. */
  const preview = (args: readonly string[], dryRun = false): string => ["hades", "review", "--loop", ...args, ...(dryRun ? ["--dry-run"] : [])].map(quote).join(" ");

  /** O escopo em palavras, para a confirmação e o estado. */
  function scopeText(f: ReviewLoopForm): string {
    if (f.scope === "author") return `as PRs abertas de ${f.author.trim().replace(/^@/, "") || "?"}`;
    if (f.scope === "prs") return [...new Set(prList(f.prs))].map((p) => `#${p}`).join(" ") || "nenhuma PR";
    return "as PRs que pedem a sua revisão";
  }

  /** Os argumentos de um loop em curso (status.json) de volta em formulário, para mostrar e para "Usar estas opções". */
  function fromArgs(args: readonly string[]): ReviewLoopForm {
    const f = initial();
    const prs: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const next = (): string => args[++i] ?? "";
      if (a === "--every") f.every = next();
      else if (a === "--author") { f.scope = "author"; f.author = next(); }
      else if (a === "--pr") { f.scope = "prs"; prs.push(next()); }
      else if (a === "--max") f.max = next();
      else if (a === "--deep") f.deep = true;
      else if (a === "--until") f.until = next();
      else if (a === "--rounds") f.rounds = next();
      else if (a === "--drafts") f.drafts = true;
      else if (a === "--skip-reviewed") f.skipReviewed = true;
      else if (a === "--terminals") f.terminals = true;
      else if (a === "--no-post") f.post = false;
      else if (a === "--note") f.note = next();
      else if (a === "--wt") f.wt = next();
    }
    f.prs = prs.join(" ");
    return f;
  }

  return { MAX_PR_NUMBER, initial, prList, validate, argsOf, preview, scopeText, fromArgs };
}

type ReviewLoopLogicApi = ReturnType<typeof makeReviewLoopLogic>;
(globalThis as unknown as { ReviewLoopLogic: ReviewLoopLogicApi }).ReviewLoopLogic = makeReviewLoopLogic();
