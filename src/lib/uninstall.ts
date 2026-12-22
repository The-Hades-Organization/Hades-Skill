// O inverso do install (src/commands/install.ts), passo a passo: monta o plano a partir do que está na máquina e só o
// aplica quando o dono pede (--yes). Uma instância por vez ($D); o que é da máquina inteira (hook, /hades,
// ~/.claude/hades) só sai com a última instância. O que guarda trabalho (worktree, $D, volumes) só sai com --purge, e o
// worktree com mudança não commitada nunca sai. A skill, o Bun e o alias ficam: o desinstalador roda de dentro deles.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join, sep } from "node:path";
import { OURS, settingsFile, unregisterHook } from "./guard-register.ts";
import { sameContent } from "./install-copy.ts";
import { otherInstances } from "./install-instance.ts";
import { firstLine, isDir, isFile, listDir, readText, realpathMissingOk } from "./fs.ts";
import { launchdLabel, unitOfLabel } from "./launchd-plist.ts";

const HADES_BRANCH = "hades/local";
const UNIT_SUFFIXES = /\.(service|timer|path|socket)$/;
/** O que o Hades grava em ~/.claude/hades; packs/ e packs-draft/ são do dono (pacotes de projeto) e ficam. */
const REGISTRY_STATE = ["guard", "limits", "usage", "work", "launchd", "instances", "instance"];

export interface Exec {
  (command: string, args: string[]): { status: number; stdout: string };
}

export interface UninstallContext {
  env: NodeJS.ProcessEnv;
  home: string;
  /** ~/.claude/hades */
  registry: string;
  /** a pasta da skill (o desinstalador roda dela; nunca é apagada) */
  skillDir: string;
  manager: "systemd" | "launchd";
  exec: Exec;
  /** `which`: o desinstalador só chama docker e loginctl se existem */
  has: (command: string) => boolean;
}

export interface Step {
  label: string;
  /** devolve o aviso quando o passo não deu certo por inteiro; undefined = feito */
  apply: () => string | undefined;
}

export interface Plan {
  data: string;
  worktree: string;
  unitPrefix: string;
  slice: string;
  composeProject: string;
  /** outras instâncias com env.sh: com alguma, o que é da máquina fica */
  others: string[];
  steps: Step[];
  /** o que fica de propósito, com o motivo (e o comando, quando o dono quiser tirar) */
  kept: string[];
}

/** Valor de `NOME="..."` no env.sh (o formato que o install grava). */
export function envValue(text: string, name: string): string {
  return new RegExp(`^${name}="?([^"#\\n]*?)"?\\s*(#.*)?$`, "m").exec(text)?.[1]?.trim() ?? "";
}

/** HADES_ID saneado como o config.sh faz: [a-z0-9_], até 24. */
export function sanitizeInstanceId(raw: string): string {
  if (/^[a-z0-9_]{0,24}$/.test(raw)) return raw;
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 24);
}

/** Os nomes que todo script usa (kit/config.sh): HU, HSLICE e HPROJ. */
export function instanceNames(id: string): { unitPrefix: string; slice: string; composeProject: string } {
  const suffix = id === "" ? "" : `_${id}`;
  return { unitPrefix: `hds${suffix}`, slice: `hades${suffix}`, composeProject: `hades${suffix}` };
}

const same = (a: string, b: string): boolean => a !== "" && b !== "" && realpathMissingOk(a) === realpathMissingOk(b);

/** $D parece de fato uma pasta de dados do Hades (o rm -rf só passa nela). */
export function looksLikeDataDir(data: string, ctx: Pick<UninstallContext, "home" | "skillDir">, worktree: string): boolean {
  const real = realpathMissingOk(data);
  if (real === "/" || real === realpathMissingOk(ctx.home) || real === realpathMissingOk(ctx.skillDir)) return false;
  if (worktree !== "" && real === realpathMissingOk(worktree)) return false;
  return isFile(join(data, "env.sh")) && (isFile(join(data, "kit.manifest")) || isFile(join(data, "kit.version")));
}

/** Os caminhos de `paths` que existem e estão dentro de `dir` (caminhos reais): apagar `dir` os levaria junto. */
export function pathsInside(dir: string, paths: string[]): string[] {
  const root = `${realpathMissingOk(dir)}${sep}`;
  return paths.filter((p) => p !== "" && existsSync(p) && realpathMissingOk(p).startsWith(root));
}

/** Todo worktree do mesmo repositório que `worktree`, com o clone principal. */
function repoWorktrees(ctx: UninstallContext, worktree: string): string[] {
  if (worktree === "" || !isDir(worktree)) return [];
  const listing = ctx.exec("git", ["-C", worktree, "worktree", "list", "--porcelain"]);
  return listing.status === 0 ? [...listing.stdout.matchAll(/^worktree (.+)$/gm)].map((m) => m[1] ?? "") : [];
}

function unitSteps(ctx: UninstallContext, names: ReturnType<typeof instanceNames>, plan: Plan): void {
  const { exec } = ctx;
  if (ctx.manager === "launchd") {
    const prefix = launchdLabel(`${names.unitPrefix}-x`).slice(0, -1); // com.hades.<HU>.
    for (const dir of [join(ctx.home, "Library", "LaunchAgents"), join(ctx.registry, "launchd")]) {
      for (const name of listDir(dir).filter((n) => n.startsWith(prefix) && n.endsWith(".plist"))) {
        const file = join(dir, name);
        const unit = unitOfLabel(name.slice(0, -".plist".length)) ?? name;
        plan.steps.push({
          label: `parar e tirar o serviço ${unit} (${file})`,
          apply: () => {
            exec("launchctl", ["bootout", `gui/${userInfo().uid}`, file]);
            rmSync(file, { force: true });
            return undefined;
          },
        });
      }
    }
    return;
  }
  const dir = ctx.env.HADES_SYSTEMD_USER_DIR || join(ctx.home, ".config", "systemd", "user");
  const files = listDir(dir).filter((n) => n.startsWith(`${names.unitPrefix}-`) && UNIT_SUFFIXES.test(n));
  // timers antes dos serviços: o timer desarmado não religa o serviço no meio
  files.sort((a, b) => Number(!a.endsWith(".timer")) - Number(!b.endsWith(".timer")) || a.localeCompare(b));
  for (const name of files) {
    plan.steps.push({
      label: `parar, desligar e apagar a unit ${name}`,
      apply: () => {
        exec("systemctl", ["--user", "disable", "--now", name]);
        rmSync(join(dir, name), { force: true });
        return undefined;
      },
    });
  }
  // transitórios no ar (jobs do painel, hds-pjob-*) que não têm arquivo
  const listed = exec("systemctl", ["--user", "list-units", "--all", "--no-legend", "--plain", `${names.unitPrefix}-*`]);
  const transient = listed.status === 0
    ? listed.stdout.split("\n").map((l) => l.trim().split(/\s+/)[0] ?? "").filter((u) => u.startsWith(`${names.unitPrefix}-`) && !files.includes(u))
    : [];
  for (const unit of transient) {
    plan.steps.push({ label: `parar a unit transitória ${unit}`, apply: () => (exec("systemctl", ["--user", "stop", unit]), undefined) });
  }
  const slice = `${names.slice}.slice`;
  if (isFile(join(dir, slice))) {
    // a slice não é parada: gates de outras sessões podem estar rodando nela; sem o arquivo, ela some quando esvaziar
    plan.steps.push({ label: `apagar a slice ${slice} (sem parar o que roda nela; some quando esvaziar)`, apply: () => (rmSync(join(dir, slice), { force: true }), undefined) });
  }
  if (files.length > 0 || isFile(join(dir, slice))) {
    plan.steps.push({
      label: "recarregar o systemd do usuário (daemon-reload)",
      apply: () => {
        const r = exec("systemctl", ["--user", "daemon-reload"]);
        exec("systemctl", ["--user", "reset-failed"]);
        return r.status === 0 ? undefined : "daemon-reload falhou; rode systemctl --user daemon-reload";
      },
    });
  }
}

function dockerSteps(ctx: UninstallContext, project: string, purge: boolean, plan: Plan): void {
  if (!ctx.has("docker")) return;
  const label = `label=com.docker.compose.project=${project}`;
  const containers = ctx.exec("docker", ["ps", "-aq", "--filter", label]);
  if (containers.status === 0 && containers.stdout.trim() !== "") {
    plan.steps.push({
      label: `derrubar os containers do projeto compose ${project}${purge ? " (com os volumes)" : " (volumes ficam)"}`,
      apply: () => {
        const r = ctx.exec("docker", ["compose", "-p", project, "down", "--remove-orphans", ...(purge ? ["-v"] : [])]);
        return r.status === 0 ? undefined : `docker compose -p ${project} down falhou; confira com docker ps -a --filter ${label}`;
      },
    });
  }
  const volumes = ctx.exec("docker", ["volume", "ls", "-q", "--filter", label]);
  const names = volumes.status === 0 ? volumes.stdout.split("\n").map((v) => v.trim()).filter(Boolean) : [];
  if (names.length === 0) return;
  if (!purge) {
    plan.kept.push(`volumes docker do projeto ${project} (${names.length}): dados da infra; saem com --purge`);
    return;
  }
  plan.steps.push({
    label: `apagar os volumes docker do projeto ${project}: ${names.join(", ")}`,
    apply: () => {
      // o `compose down -v` do passo anterior já pode ter levado todos: só sai o que ainda existe
      const now = ctx.exec("docker", ["volume", "ls", "-q", "--filter", label]);
      if (now.status !== 0) return `docker volume ls falhou; confira com docker volume ls --filter ${label}`;
      const left = now.stdout.split("\n").map((v) => v.trim()).filter(Boolean);
      if (left.length === 0) return undefined;
      const r = ctx.exec("docker", ["volume", "rm", ...left]);
      return r.status === 0 ? undefined : `docker volume rm falhou (volume em uso?): ${left.join(" ")}`;
    },
  });
}

function lingerStep(ctx: UninstallContext, data: string, plan: Plan): void {
  const marked = (dir: string): boolean => isFile(join(dir, "linger.mine")) || isFile(join(dir, "panel-linger.mine"));
  if (!marked(data) || ctx.manager !== "systemd") return;
  if (plan.others.some(marked)) {
    plan.kept.push("linger do systemd: outra instância também o pede");
    return;
  }
  if (!ctx.has("loginctl")) return;
  const user = ctx.env.USER || userInfo().username;
  plan.steps.push({
    label: `desligar o linger que o Hades ligou (loginctl disable-linger ${user})`,
    apply: () => (ctx.exec("loginctl", ["disable-linger", user]).status === 0 ? undefined : `loginctl disable-linger ${user} falhou`),
  });
}

function registrySteps(ctx: UninstallContext, data: string, plan: Plan): void {
  const instances = join(ctx.registry, "instances");
  for (const name of listDir(instances)) {
    const file = join(instances, name);
    if (!isFile(file) || !same(firstLine(file), data)) continue;
    plan.steps.push({ label: `tirar o registro ${file}`, apply: () => (rmSync(file, { force: true }), undefined) });
  }
  const standard = join(ctx.registry, "instance");
  if (!same(firstLine(standard), data)) return;
  const next = plan.others[0];
  plan.steps.push(next === undefined
    ? { label: `tirar a instância padrão ${standard}`, apply: () => (rmSync(standard, { force: true }), undefined) }
    : { label: `instância padrão passa a ser ${next}`, apply: () => (writeFileSync(standard, `${next}\n`), undefined) });
}

function hookStep(ctx: UninstallContext, plan: Plan): void {
  const file = settingsFile(ctx.env);
  if (!OURS.test(readText(file) ?? "")) return;
  plan.steps.push({
    label: `tirar o hook da Hades de ${file} (os outros hooks ficam)`,
    apply: () => {
      const r = unregisterHook(ctx.env);
      return "error" in r ? r.error : undefined;
    },
  });
}

function machineSteps(ctx: UninstallContext, plan: Plan): void {
  if (plan.others.length > 0) {
    plan.kept.push(`hook e /hades: ${plan.others.length} outra(s) instância(s) seguem usando (${plan.others.join(", ")})`);
    return;
  }
  hookStep(ctx, plan);
  const source = join(ctx.skillDir, "commands", "hades.md");
  const claudeCommand = join(ctx.env.HADES_CLAUDE_COMMANDS || join(ctx.home, ".claude", "commands"), "hades.md");
  if (isFile(claudeCommand)) {
    if (isFile(source) && sameContent(source, claudeCommand)) plan.steps.push({ label: `apagar o /hades do Claude Code (${claudeCommand})`, apply: () => (rmSync(claudeCommand, { force: true }), undefined) });
    else plan.kept.push(`${claudeCommand}: difere do da skill (editado à mão); apague se não quiser mais`);
  }
}

function worktreeSteps(ctx: UninstallContext, worktree: string, plan: Plan): void {
  if (worktree === "" || !isDir(worktree)) return;
  const listing = ctx.exec("git", ["-C", worktree, "worktree", "list", "--porcelain"]);
  const main = listing.status === 0 ? (/^worktree (.+)$/m.exec(listing.stdout)?.[1] ?? "") : "";
  if (main === "" || same(main, worktree)) {
    plan.kept.push(`${worktree}: não é um worktree separado do clone principal; nunca é apagado`);
    return;
  }
  const dirty = ctx.exec("git", ["-C", worktree, "status", "--porcelain"]);
  if (dirty.status !== 0 || dirty.stdout.trim() !== "") {
    plan.kept.push(`${worktree}: tem mudança não commitada (ou o git não respondeu); commite ou descarte e rode de novo`);
    return;
  }
  const branch = ctx.exec("git", ["-C", worktree, "rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  plan.steps.push({
    label: `remover o worktree ${worktree}${branch === HADES_BRANCH ? ` e a branch ${HADES_BRANCH} (o install a recria da base)` : ""}`,
    apply: () => {
      const r = ctx.exec("git", ["-C", main, "worktree", "remove", worktree]);
      if (r.status !== 0) return `git worktree remove ${worktree} falhou; nada foi forçado`;
      if (branch === HADES_BRANCH && ctx.exec("git", ["-C", main, "branch", "-D", HADES_BRANCH]).status !== 0) return `a branch ${HADES_BRANCH} ficou (git branch -D recusou)`;
      return undefined;
    },
  });
}

function purgeSteps(ctx: UninstallContext, plan: Plan): void {
  worktreeSteps(ctx, plan.worktree, plan);
  const inside = pathsInside(plan.data, [...new Set([plan.worktree, ...repoWorktrees(ctx, plan.worktree), ctx.home, ctx.skillDir, ctx.registry, ...plan.others])]);
  if (inside.length > 0) {
    plan.kept.push(`pasta de dados ${plan.data}: contém ${inside.join(", ")}, que sairia junto; tire de lá e rode de novo com --dir ${plan.data} --purge`);
  } else if (looksLikeDataDir(plan.data, ctx, plan.worktree)) {
    plan.steps.push({ label: `apagar a pasta de dados ${plan.data} (estado, logs, segredos e configurações)`, apply: () => (rmSync(plan.data, { recursive: true, force: true }), undefined) });
  } else if (existsSync(plan.data)) {
    plan.kept.push(`${plan.data}: não parece uma pasta de dados do Hades (sem env.sh e kit.manifest); apague à mão se for`);
  }
  if (plan.others.length > 0) return;
  const present = REGISTRY_STATE.filter((n) => existsSync(join(ctx.registry, n)));
  if (present.length > 0) {
    plan.steps.push({
      label: `apagar o estado da Hades em ${ctx.registry}: ${present.join(", ")}`,
      apply: () => {
        for (const name of present) rmSync(join(ctx.registry, name), { recursive: true, force: true });
        if (listDir(ctx.registry).length === 0) rmSync(ctx.registry, { recursive: true, force: true });
        return undefined;
      },
    });
  }
  const own = listDir(ctx.registry).filter((n) => !REGISTRY_STATE.includes(n));
  if (own.length > 0) plan.kept.push(`${ctx.registry}/{${own.join(",")}}: não é estado que o desinstalador apaga (os pacotes de projeto são do dono); apague à mão se não quiser mais`);
}

/** O plano da desinstalação da instância $D. Lê a máquina; não muda nada. */
export function planUninstall(ctx: UninstallContext, data: string, purge: boolean): Plan {
  const envText = readText(join(data, "env.sh")) ?? "";
  const names = instanceNames(sanitizeInstanceId(envValue(envText, "HADES_ID")));
  const plan: Plan = {
    data,
    worktree: envValue(envText, "W"),
    ...names,
    others: otherInstances(ctx.registry, data),
    steps: [],
    kept: [],
  };
  unitSteps(ctx, names, plan);
  dockerSteps(ctx, names.composeProject, purge, plan);
  lingerStep(ctx, data, plan);
  registrySteps(ctx, data, plan);
  machineSteps(ctx, plan);
  if (purge) purgeSteps(ctx, plan);
  else {
    if (plan.worktree !== "" && isDir(plan.worktree)) plan.kept.push(`worktree ${plan.worktree} (branch ${HADES_BRANCH}): sai com --purge`);
    if (isDir(data)) plan.kept.push(`pasta de dados ${data} (estado, logs, segredos): sai com --purge`);
  }
  return plan;
}

/** Aplica o plano na ordem; um passo que falha não para os outros. Devolve os avisos. */
export function applyPlan(plan: Plan, log: (line: string) => void): string[] {
  const problems: string[] = [];
  for (const step of plan.steps) {
    let problem: string | undefined;
    try {
      problem = step.apply();
    } catch (error) {
      problem = `${step.label}: ${(error as Error).message}`;
    }
    log(`${problem === undefined ? "ok" : "AVISO"}  ${step.label}${problem === undefined ? "" : ` — ${problem}`}`);
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}
