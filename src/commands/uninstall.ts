// `hades uninstall`: desfaz o que o `hades install` fez numa instância. Sem --yes só mostra o plano; nada muda.
// A lógica e as regras de segurança estão em src/lib/uninstall.ts; reference/cli.md §uninstall.
import { EXIT, out, warn } from "../lib/output.ts";
import { instanceFor } from "../lib/instance.ts";
import { isFile } from "../lib/fs.ts";
import { hadesHome, home, skillRoot } from "../lib/paths.ts";
import { run, which } from "../lib/proc.ts";
import { managerKind } from "../lib/service-manager.ts";
import { applyPlan, planUninstall, type UninstallContext } from "../lib/uninstall.ts";
import { join, resolve } from "node:path";

export const USAGE = `Desinstala a Hades de uma instância (o inverso do kit/install.sh). Sem --yes, só mostra o plano.
  hades uninstall [--dir <$D>] [--purge] [--yes]
    --dir <$D>   pasta de dados da instância (padrão: a do projeto do diretório atual, senão a padrão)
    --purge      também apaga o worktree (só se limpo) e a branch hades/local, a pasta de dados ($D: estado,
                 logs, segredos), os volumes docker do projeto e, na última instância, o estado em ~/.claude/hades
    --yes        aplica o plano
  Sempre sai: units e timers do usuário (<HU>-*), a slice, os containers do projeto compose, o linger que o Hades
  ligou e o registro da instância. Na última instância também o hook (settings.json, só as entradas da
  Hades) e o /hades do Claude Code. Nunca sai: a skill, o Bun e o alias (o comando final é impresso).`;

function parse(args: string[]): { dir?: string; purge: boolean; yes: boolean } | undefined {
  const opts: { dir?: string; purge: boolean; yes: boolean } = { purge: false, yes: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--purge") opts.purge = true;
    else if (arg === "--yes") opts.yes = true;
    else if (arg === "--dir" && args[i + 1]) opts.dir = resolve(args[(i += 1)] as string);
    else return undefined;
  }
  return opts;
}

export function uninstallCommand(args: string[]): number {
  if (args[0] === "help" || args[0] === "--help") {
    out(USAGE);
    return EXIT.ok;
  }
  const opts = parse(args);
  if (opts === undefined) {
    warn(USAGE);
    return EXIT.usage;
  }
  const data = opts.dir ?? instanceFor(process.cwd());
  if (data === undefined || !isFile(join(data, "env.sh"))) {
    warn(`nenhuma instância do Hades ${data === undefined ? "registrada para este diretório" : `em ${data} (sem env.sh)`}: aponte com --dir <$D> (hades instance list)`);
    return EXIT.fail;
  }
  const ctx: UninstallContext = {
    env: process.env,
    home: home(),
    registry: hadesHome(),
    skillDir: skillRoot,
    manager: managerKind() === "launchd" ? "launchd" : "systemd",
    exec: (command, argv) => run(command, argv, { timeoutMs: 120_000 }),
    has: (command) => which(command) !== undefined,
  };
  const plan = planUninstall(ctx, data, opts.purge);
  out(`Hades: desinstalar a instância ${data}${opts.purge ? " (com --purge)" : ""}`);
  out(`  units ${plan.unitPrefix}-*, slice ${plan.slice}, projeto compose ${plan.composeProject}${plan.worktree ? `, worktree ${plan.worktree}` : ""}`);
  out("");
  out(plan.steps.length === 0 ? "Nada a desfazer nesta instância." : "Passos:");
  for (const step of plan.steps) out(`  - ${step.label}`);
  const kept = [
    ...plan.kept,
    `a skill em ${skillRoot}: rm -rf ${skillRoot}`,
    "o Bun (~/.bun) e o alias hades no ~/.bashrc, se não usar mais: rm -rf ~/.bun e apague as linhas do ~/.bashrc",
    "rerere.enabled e rerere.autoupdate no .git/config do clone: git config --unset rerere.enabled (o install ligou; pode já estar ligado antes)",
  ];
  out("");
  out("Fica:");
  for (const line of kept) out(`  - ${line}`);
  if (!opts.yes) {
    out("");
    out(`Nada foi mudado. Para aplicar: hades uninstall${opts.dir ? ` --dir ${data}` : ""}${opts.purge ? " --purge" : ""} --yes`);
    return EXIT.ok;
  }
  out("");
  const problems = applyPlan(plan, out);
  out("");
  if (problems.length > 0) {
    warn(`Desinstalação com ${problems.length} aviso(s); o resto foi feito.`);
    return EXIT.fail;
  }
  out("Desinstalação concluída.");
  return EXIT.ok;
}
