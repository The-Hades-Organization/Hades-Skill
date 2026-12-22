/// <reference path="../../../kit/panel/ui/review-loop-logic.tsx" />
// Iniciar o loop de revisão pelo painel: a regra do formulário (review-loop-logic.tsx) contra a `parseLoopArgs` da CLI, a
// validação do servidor (`loopLaunch`) e o `args` que o loop grava no status.json. Contrato: reference/panel.md §Revisões.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LoopArgError, loopArgsOf, parseLoopArgs } from "../../../src/lib/review-loop.ts";
import { readStatus, takeLoopLock, writeStatus } from "../../../src/lib/review-loop-store.ts";
import { BadRequest } from "../../../src/panel/http.ts";
import { loopLaunch, reviewsLoopOverview } from "../../../src/panel/reviews-loop.ts";
import "../../../kit/panel/ui/review-loop-logic.tsx";

type Logic = ReturnType<typeof makeReviewLoopLogic>;
const L = (globalThis as unknown as { ReviewLoopLogic: Logic }).ReviewLoopLogic;
const NOW = new Date("2026-11-04T12:00:00Z");
const form = (extra: Partial<ReviewLoopForm>): ReviewLoopForm => ({ ...L.initial(), ...extra });
const cli = (args: string[]): unknown => parseLoopArgs(args, NOW, 0, 30);

const root = mkdtempSync(join(tmpdir(), "hades-review-loop-form-"));
const envAntes = process.env.HADES_WORK_ROOT;
afterAll(() => {
  if (envAntes === undefined) delete process.env.HADES_WORK_ROOT;
  else process.env.HADES_WORK_ROOT = envAntes;
  rmSync(root, { recursive: true, force: true });
});

// Tabela comum: o formulário, o erro esperado no campo (ou nenhum) e o que a CLI faz com os argumentos que ele gera.
// "aceita"/"recusa" = parseLoopArgs; "omitido" = o campo obrigatório vazio não vira argumento (a regra é só da tela).
const CASOS: [string, Partial<ReviewLoopForm>, Partial<Record<ReviewLoopField, string>>, "aceita" | "recusa" | "omitido"][] = [
  ["padrão (review-requested, publica)", {}, {}, "aceita"],
  ["intervalo em minutos", { every: "45m" }, {}, "aceita"],
  ["intervalo em horas e dias no teto", { every: "1d" }, {}, "aceita"],
  ["intervalo no piso", { every: "1m" }, {}, "aceita"],
  ["intervalo zero", { every: "0m" }, { every: "entre 1m e 24h" }, "recusa"],
  ["intervalo acima de 24 h", { every: "25h" }, { every: "entre 1m e 24h" }, "recusa"],
  ["intervalo sem unidade", { every: "30" }, { every: "use 30m, 2h ou 1d" }, "recusa"],
  ["intervalo em segundos", { every: "30s" }, { every: "use 30m, 2h ou 1d" }, "recusa"],
  ["autor válido", { scope: "author", author: "alguem-1" }, {}, "aceita"],
  ["autor com @ na frente", { scope: "author", author: "@alguem" }, {}, "aceita"],
  ["autor inválido", { scope: "author", author: "a_b" }, { author: "não é um login do GitHub" }, "recusa"],
  ["autor longo demais", { scope: "author", author: "a".repeat(40) }, { author: "não é um login do GitHub" }, "recusa"],
  ["autor vazio", { scope: "author", author: "" }, { author: "informe o login" }, "omitido"],
  ["PRs com vírgula e #", { scope: "prs", prs: "#12, 34 12" }, {}, "aceita"],
  ["PR não numérica", { scope: "prs", prs: "12 abc" }, { prs: "só números de PR, separados por espaço" }, "recusa"],
  ["PR zero", { scope: "prs", prs: "0" }, { prs: "só números de PR, separados por espaço" }, "recusa"],
  ["PR acima do teto", { scope: "prs", prs: "10000001" }, { prs: "só números de PR, separados por espaço" }, "recusa"],
  ["PRs vazias", { scope: "prs", prs: " " }, { prs: "informe ao menos uma PR" }, "omitido"],
  ["max válido", { max: "3" }, {}, "aceita"],
  ["max zero", { max: "0" }, { max: "número inteiro a partir de 1" }, "recusa"],
  ["max negativo", { max: "-2" }, { max: "número inteiro a partir de 1" }, "recusa"],
  ["rodadas no teto", { rounds: "1440" }, {}, "aceita"],
  ["rodadas acima do teto", { rounds: "1441" }, { rounds: "de 1 a 1440" }, "recusa"],
  ["rodadas fracionadas", { rounds: "1.5" }, { rounds: "de 1 a 1440" }, "recusa"],
  ["até HH:MM", { until: "18:30" }, {}, "aceita"],
  ["até ISO com Z", { until: "2026-11-04T18:00:00Z" }, {}, "aceita"],
  ["até ISO com fuso", { until: "2026-11-04T18:00:00-03:00" }, {}, "aceita"],
  ["até hora inválida", { until: "24:00" }, { until: "use HH:MM ou data ISO com fuso (Z ou ±hh:mm)" }, "recusa"],
  ["até ISO sem fuso", { until: "2026-11-04T18:00:00" }, { until: "use HH:MM ou data ISO com fuso (Z ou ±hh:mm)" }, "recusa"],
  ["até data impossível", { until: "2026-13-40T18:00:00Z" }, { until: "data inválida" }, "recusa"],
  ["todas as chaves", { deep: true, drafts: true, skipReviewed: true, terminals: true, post: false }, {}, "aceita"],
  ["nota e clone", { note: "loop do dia", wt: "/tmp/clone" }, {}, "aceita"],
  ["nota que parece flag", { note: "--deep" }, { note: "não pode começar com --" }, "recusa"],
];

describe("formulário do loop: validação espelha a parseLoopArgs", () => {
  for (const [nome, campos, erros, naCli] of CASOS) {
    test(`${nome}: tela ${Object.keys(erros).length ? "marca o erro" : "aceita"}, CLI ${naCli}`, () => {
      const f = form(campos);
      expect(L.validate(f)).toEqual(erros);
      const args = L.argsOf(f);
      if (naCli === "recusa") expect(() => cli(args)).toThrow(LoopArgError);
      else expect(() => cli(args)).not.toThrow();
    });
  }
});

describe("formulário do loop: argumentos e prévia", () => {
  test("dado o formulário padrão, então não há argumento: a CLI usa os padrões dela", () => {
    expect(L.argsOf(L.initial())).toEqual([]);
    expect(L.preview([])).toBe("hades review --loop");
  });

  test("dado tudo preenchido, então os argumentos saem na ordem do USAGE e a CLI lê as mesmas opções", () => {
    const f = form({ scope: "author", author: "@alguem", every: "2h", max: "3", deep: true, until: "18:00", rounds: "4", drafts: true,
      skipReviewed: true, terminals: true, post: false, note: "Loop do dia", wt: "/tmp/clone" });
    const args = L.argsOf(f);
    expect(args).toEqual(["--every", "2h", "--author", "alguem", "--max", "3", "--deep", "--until", "18:00", "--rounds", "4", "--drafts",
      "--skip-reviewed", "--terminals", "--no-post", "--note", "Loop do dia", "--wt", "/tmp/clone"]);
    expect(parseLoopArgs(args, NOW, 0, 30)).toMatchObject({ everyMs: 2 * 3_600_000, author: "alguem", max: 3, deep: true, rounds: 4, drafts: true,
      skipReviewed: true, terminals: true, post: false, note: "Loop do dia", wt: "/tmp/clone" });
    expect(L.preview(args, true)).toBe("hades review --loop --every 2h --author alguem --max 3 --deep --until 18:00 --rounds 4 --drafts --skip-reviewed --terminals --no-post --note 'Loop do dia' --wt /tmp/clone --dry-run");
  });

  test("dado o escopo PRs, então cada número vira um --pr (sem repetir) e --drafts não sai (com --pr o rascunho já entra)", () => {
    expect(L.argsOf(form({ scope: "prs", prs: "#12, 34 12", drafts: true }))).toEqual(["--pr", "12", "--pr", "34"]);
  });

  test("dado o escopo trocado, então o campo do outro escopo não vaza: --author e --pr nunca saem juntos", () => {
    expect(L.argsOf(form({ scope: "prs", prs: "7", author: "alguem" }))).toEqual(["--pr", "7"]);
    expect(L.argsOf(form({ scope: "author", prs: "7", author: "alguem" }))).toEqual(["--author", "alguem"]);
    expect(L.argsOf(form({ scope: "requested", prs: "7", author: "alguem" }))).toEqual([]);
  });

  test("escopo em palavras para a confirmação", () => {
    expect(L.scopeText(L.initial())).toBe("as PRs que pedem a sua revisão");
    expect(L.scopeText(form({ scope: "author", author: "@alguem" }))).toBe("as PRs abertas de alguem");
    expect(L.scopeText(form({ scope: "prs", prs: "3 1" }))).toBe("#3 #1");
  });

  test("fromArgs devolve o formulário dos argumentos gravados no status", () => {
    const f = form({ scope: "prs", prs: "5 9", every: "45m", post: false, rounds: "2" });
    expect(L.argsOf(L.fromArgs(L.argsOf(f)))).toEqual(L.argsOf(f));
  });
});

describe("servidor: loopLaunch valida com a CLI", () => {
  const wt = mkdtempSync(join(root, "wt-"));
  const launch = (args: unknown, dryRun = false): ReturnType<typeof loopLaunch> => loopLaunch({ args }, wt, { dryRun, now: NOW, everyMin: 30 });
  const refusal = (args: unknown, dryRun = false): string => {
    try {
      launch(args, dryRun);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequest);
      return (error as Error).message;
    }
    throw new Error("devia recusar");
  };

  test("dado args válidos sem --wt, então ganha o --wt do painel", () => {
    expect(launch(["--author", "alguem", "--no-post"])).toEqual({ args: ["--author", "alguem", "--no-post", "--wt", wt], wt, post: false });
    expect(launch([]).args).toEqual(["--wt", wt]);
  });

  test("dado --wt explícito, então fica o do dono, e pasta que não existe é recusada", () => {
    const other = mkdtempSync(join(root, "outro-"));
    expect(launch(["--wt", other])).toMatchObject({ args: ["--wt", other], wt: other, post: true });
    expect(refusal(["--wt", join(root, "nao-existe")])).toContain("não é uma pasta");
  });

  test("dado os erros da CLI, então a mensagem é a dela", () => {
    expect(refusal(["--author", "a", "--pr", "1"])).toBe("--author e --pr não se combinam: o escopo é um ou outro");
    expect(refusal(["--every"])).toBe("--every: faltou o valor");
    expect(refusal(["--note", "--deep"])).toBe("--note: faltou o valor");
    expect(refusal(["--max", "0"])).toBe("--max: '0' fora de 1..10000000");
    expect(refusal(["--rounds", "2000"])).toBe("--rounds: '2000' fora de 1..1440");
    expect(refusal(["--until", "amanhã"])).toContain("--until: 'amanhã' precisa de HH:MM");
    expect(refusal(["--force"])).toBe("argumento desconhecido: --force");
  });

  test("dado --loop, --dry-run ou corpo fora do formato, então recusa antes da CLI", () => {
    expect(refusal(["--dry-run"])).toContain("use Simular");
    expect(refusal(["--loop"])).toContain("use Simular");
    expect(refusal("--deep")).toContain("lista");
    expect(refusal([1])).toContain("lista");
    expect(refusal(["--note", "a\nb"])).toContain("uma linha");
  });

  test("dado um loop vivo no repositório, então iniciar recusa e simular segue", () => {
    process.env.HADES_WORK_ROOT = join(root, "work");
    const repo = mkdtempSync(join(root, "repo-"));
    expect(Bun.spawnSync(["git", "-C", repo, "init", "-q"]).exitCode).toBe(0);
    expect(Bun.spawnSync(["git", "-C", repo, "remote", "add", "origin", "git@github.com:org/repo.git"]).exitCode).toBe(0);
    const dir = join(root, "work", "org__repo", "review-loop");
    mkdirSync(dir, { recursive: true });
    expect(takeLoopLock(dir)).toBe(true);
    expect(() => loopLaunch({ args: [] }, repo, { dryRun: false, now: NOW, everyMin: 30 })).toThrow("já há um loop de revisão rodando");
    expect(loopLaunch({ args: [] }, repo, { dryRun: true, now: NOW, everyMin: 30 }).args).toEqual(["--wt", repo]);
  });
});

describe("status.json guarda as opções do loop", () => {
  test("loopArgsOf devolve argumentos que a parseLoopArgs lê de volta nas mesmas opções", () => {
    const o = parseLoopArgs(["--every", "90m", "--pr", "7", "--pr", "9", "--max", "2", "--deep", "--until", "18:00", "--rounds", "3", "--drafts",
      "--skip-reviewed", "--terminals", "--no-post", "--note", "nota", "--wt", "/tmp/x"], NOW, -180, 30);
    const args = loopArgsOf(o);
    expect(args).toEqual(["--every", "90m", "--pr", "7", "--pr", "9", "--max", "2", "--deep", "--until", "2026-11-04T21:00:00Z", "--rounds", "3",
      "--drafts", "--skip-reviewed", "--terminals", "--no-post", "--note", "nota", "--wt", "/tmp/x"]);
    expect(parseLoopArgs(args, NOW, -180, 30)).toEqual(o);
    expect(loopArgsOf(parseLoopArgs([], NOW, 0, 60))).toEqual(["--every", "1h"]);
    expect(loopArgsOf(parseLoopArgs(["--every", "1440m"], NOW, 0, 30))).toEqual(["--every", "1d"]);
  });

  test("args vai e volta pelo status.json; status antigo sem args segue legível e a rota não inventa o campo", () => {
    process.env.HADES_WORK_ROOT = join(root, "work-status");
    const dir = join(root, "work-status", "org__repo", "review-loop");
    mkdirSync(dir, { recursive: true });
    const base = { state: "rodando" as const, pid: 1, since: "2026-11-04T11:00:00Z", round: 1, nextAt: undefined, reason: undefined };
    writeStatus(dir, base);
    expect(readStatus(dir)).not.toHaveProperty("args");
    const repo = mkdtempSync(join(root, "repo-status-"));
    Bun.spawnSync(["git", "-C", repo, "init", "-q"]);
    Bun.spawnSync(["git", "-C", repo, "remote", "add", "origin", "https://github.com/org/repo.git"]);
    expect(reviewsLoopOverview(repo).status).not.toHaveProperty("args");
    writeStatus(dir, { ...base, args: ["--every", "30m", "--no-post"] });
    expect(readStatus(dir)?.args).toEqual(["--every", "30m", "--no-post"]);
    expect((reviewsLoopOverview(repo).status as { args: string[] }).args).toEqual(["--every", "30m", "--no-post"]);
  });
});
