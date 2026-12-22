// Grupo uninstall: o inverso do install. O plano não muda nada; o --yes tira só o que é da instância (units do prefixo
// dela, registro, containers) e, na última instância, o que é da máquina (só as entradas da Hades no hook); o --purge
// apaga o worktree limpo, a pasta de dados e o estado, nunca o worktree com mudança nem o que é do dono.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unregisterHook } from "../../../src/lib/guard-register.ts";
import { run } from "../../../src/lib/proc.ts";
import {
  applyPlan, envValue, instanceNames, looksLikeDataDir, planUninstall, sanitizeInstanceId, type UninstallContext,
} from "../../../src/lib/uninstall.ts";
import { SKILL } from "./lib/rig";

const T = mkdtempSync(join(tmpdir(), "hades-uninstall-"));
afterAll(() => rmSync(T, { recursive: true, force: true }));

const OUR_HOOK = "~/.bun/bin/bun ~/.claude/skills/hades/src/hook.ts";
const OTHER_HOOK = "~/bin/meu-hook.sh";

interface Rig {
  home: string;
  data: string;
  registry: string;
  units: string;
  calls: string[];
  ctx: UninstallContext;
}

let n = 0;
/** Uma máquina de mentira: HOME, $D, registro, units, hooks e /hades. Só o git roda de verdade. */
function rig(opts: { id?: string; worktree?: string; dockerVolumes?: string[] } = {}): Rig {
  const home = join(T, `home${(n += 1)}`);
  const data = join(home, "proj-hades-data");
  const registry = join(home, ".claude", "hades");
  const units = join(home, ".config", "systemd", "user");
  for (const dir of [data, join(registry, "instances"), join(registry, "work"), join(registry, "packs"), units, join(home, ".claude", "commands")]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(data, "env.sh"), `W="${opts.worktree ?? ""}"          # worktree\nD="${data}"\nHADES_ID="${opts.id ?? ""}"     # instância\n`);
  writeFileSync(join(data, "kit.manifest"), "");
  writeFileSync(join(data, "linger.mine"), "");
  writeFileSync(join(registry, "instances", "proj"), `${data}\n`);
  writeFileSync(join(registry, "instance"), `${data}\n`);
  const prefix = instanceNames(opts.id ?? "").unitPrefix;
  for (const unit of [`${prefix}-panel.service`, `${prefix}-logrotate.timer`, `${prefix}-logrotate.service`, "hds_outra-panel.service", "outro.service"]) writeFileSync(join(units, unit), "[Unit]\n");
  writeFileSync(join(units, `${instanceNames(opts.id ?? "").slice}.slice`), "[Slice]\n");
  const hooks = {
    model: "x",
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: OUR_HOOK }, { type: "command", command: OTHER_HOOK }] }],
      Stop: [{ hooks: [{ type: "command", command: OUR_HOOK }] }],
    },
  };
  writeFileSync(join(home, ".claude", "settings.json"), `${JSON.stringify(hooks, null, 2)}\n`);
  cpSync(join(SKILL, "commands", "hades.md"), join(home, ".claude", "commands", "hades.md"));

  const calls: string[] = [];
  const volumes = opts.dockerVolumes ?? [];
  const ctx: UninstallContext = {
    env: {
      HADES_CLAUDE_SETTINGS: join(home, ".claude", "settings.json"),
      HADES_SYSTEMD_USER_DIR: units,
      USER: "dono",
    },
    home,
    registry,
    skillDir: SKILL,
    manager: "systemd",
    exec: (command, args) => {
      if (command === "git") return run(command, args);
      calls.push(`${command} ${args.join(" ")}`);
      if (command === "systemctl" && args.includes("list-units")) return { status: 0, stdout: `${prefix}-pjob-1.service loaded active running job\n` };
      if (command === "docker" && args[0] === "ps") return { status: 0, stdout: "abc123\n" };
      if (command === "docker" && args[0] === "volume" && args[1] === "ls") return { status: 0, stdout: volumes.map((v) => `${v}\n`).join("") };
      return { status: 0, stdout: "" };
    },
    has: () => true,
  };
  return { home, data, registry, units, calls, ctx };
}

/** Todo arquivo sob a pasta, com o conteúdo: a foto que prova que o plano não mexeu em nada. */
function snapshot(root: string): string {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) out.push(`${path} -> link`);
      else if (st.isDirectory()) walk(path);
      else out.push(`${path} ${readFileSync(path, "utf8")}`);
    }
  };
  walk(root);
  return out.join("\n");
}

const MUTATING = /disable|stop|daemon-reload|reset-failed|down|volume rm|disable-linger/;

describe("uninstall", () => {
  test("envValue, sanitizeInstanceId e instanceNames seguem o env.sh e o config.sh", () => {
    const env = 'W="/w/proj-hades"          # worktree\nHADES_ID="alfa"     # instância\nVAZIO=""\n';
    expect(envValue(env, "W")).toBe("/w/proj-hades");
    expect(envValue(env, "HADES_ID")).toBe("alfa");
    expect(envValue(env, "VAZIO")).toBe("");
    expect(envValue(env, "FALTA")).toBe("");
    expect(sanitizeInstanceId("Alfa-1")).toBe("alfa_1");
    expect(instanceNames("")).toEqual({ unitPrefix: "hds", slice: "hades", composeProject: "hades" });
    expect(instanceNames("alfa")).toEqual({ unitPrefix: "hds_alfa", slice: "hades_alfa", composeProject: "hades_alfa" });
  });

  test("unregisterHook tira só as entradas da Hades, mantém o resto do arquivo e é idempotente", () => {
    const r = rig();
    const file = r.ctx.env.HADES_CLAUDE_SETTINGS as string;
    const first = unregisterHook(r.ctx.env);
    expect(first).toEqual({ file, removed: 2, changed: true });
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.model).toBe("x");
    expect(doc.hooks).toEqual({ PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: OTHER_HOOK }] }] });
    expect(unregisterHook(r.ctx.env)).toEqual({ file, removed: 0, changed: false });
  });

  test("unregisterHook: arquivo ausente não é erro; JSON inválido devolve erro e não grava", () => {
    const missing = join(T, "nao-existe.json");
    expect(unregisterHook({ HADES_CLAUDE_SETTINGS: missing })).toEqual({ file: missing, removed: 0, changed: false });
    const broken = join(T, "quebrado.json");
    writeFileSync(broken, "{ não é json");
    expect("error" in unregisterHook({ HADES_CLAUDE_SETTINGS: broken })).toBe(true);
    expect(readFileSync(broken, "utf8")).toBe("{ não é json");
  });

  test("o plano não muda nada: nem arquivo, nem comando que altera a máquina", () => {
    const r = rig();
    const before = snapshot(r.home);
    const plan = planUninstall(r.ctx, r.data, true);
    expect(plan.steps.length).toBeGreaterThan(0);
    expect(snapshot(r.home)).toBe(before);
    expect(r.calls.filter((c) => MUTATING.test(c))).toEqual([]);
  });

  test("--yes na última instância: tira units do prefixo, registro, hooks da Hades e o /hades; $D fica", () => {
    const r = rig();
    const plan = planUninstall(r.ctx, r.data, false);
    expect(applyPlan(plan, () => {})).toEqual([]);
    expect(readdirSync(r.units).sort()).toEqual(["hds_outra-panel.service", "outro.service"]);
    expect(r.calls).toContain("systemctl --user disable --now hds-panel.service");
    expect(r.calls).toContain("systemctl --user stop hds-pjob-1.service");
    expect(r.calls).toContain("systemctl --user daemon-reload");
    expect(r.calls.some((c) => c.includes("hds_outra"))).toBe(false);
    expect(r.calls.some((c) => /stop hades\.slice/.test(c))).toBe(false);
    // o timer é desligado antes do serviço que ele dispara
    expect(r.calls.indexOf("systemctl --user disable --now hds-logrotate.timer")).toBeLessThan(r.calls.indexOf("systemctl --user disable --now hds-logrotate.service"));
    expect(r.calls).toContain("docker compose -p hades down --remove-orphans");
    expect(r.calls).toContain("loginctl disable-linger dono");
    expect(existsSync(join(r.registry, "instances", "proj"))).toBe(false);
    expect(existsSync(join(r.registry, "instance"))).toBe(false);
    const settings = JSON.parse(readFileSync(r.ctx.env.HADES_CLAUDE_SETTINGS as string, "utf8"));
    expect(JSON.stringify(settings)).toContain(OTHER_HOOK);
    expect(JSON.stringify(settings)).not.toContain("hook.ts");
    expect(existsSync(join(r.home, ".claude", "commands", "hades.md"))).toBe(false);
    expect(existsSync(SKILL)).toBe(true);
    expect(existsSync(join(r.data, "env.sh"))).toBe(true);
    expect(plan.kept.some((k) => k.includes(r.data))).toBe(true);
  });

  test("instância com HADES_ID: só as units hds_<id>-* e a slice hades_<id>", () => {
    const r = rig({ id: "beta" });
    applyPlan(planUninstall(r.ctx, r.data, false), () => {});
    expect(readdirSync(r.units).sort()).toEqual(["hds_outra-panel.service", "outro.service"]);
    expect(r.calls).toContain("docker compose -p hades_beta down --remove-orphans");
  });

  test("com outra instância: o que é da máquina e o linger pedido por ela ficam, e a padrão passa para ela", () => {
    const r = rig();
    const other = join(r.home, "outra-data");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "env.sh"), 'HADES_ID="outra"\n');
    writeFileSync(join(other, "linger.mine"), "");
    writeFileSync(join(r.registry, "instances", "outra"), `${other}\n`);
    const plan = planUninstall(r.ctx, r.data, false);
    applyPlan(plan, () => {});
    expect(readFileSync(join(r.registry, "instance"), "utf8")).toBe(`${other}\n`);
    expect(existsSync(join(r.registry, "instances", "outra"))).toBe(true);
    expect(JSON.stringify(JSON.parse(readFileSync(r.ctx.env.HADES_CLAUDE_SETTINGS as string, "utf8")))).toContain("hook.ts");
    expect(existsSync(join(r.home, ".claude", "commands", "hades.md"))).toBe(true);
    expect(r.calls.some((c) => c.startsWith("loginctl"))).toBe(false);
    expect(plan.kept.some((k) => k.includes("outra instância"))).toBe(true);
  });

  test("/hades editado à mão fica, com aviso", () => {
    const r = rig();
    writeFileSync(join(r.home, ".claude", "commands", "hades.md"), "meu /hades\n");
    const plan = planUninstall(r.ctx, r.data, false);
    applyPlan(plan, () => {});
    expect(readFileSync(join(r.home, ".claude", "commands", "hades.md"), "utf8")).toBe("meu /hades\n");
    expect(plan.kept.filter((k) => k.includes("hades.md")).length).toBe(1);
  });

  test("--purge: worktree limpo e a branch hades/local saem, $D e o estado saem, packs/ do dono e o clone ficam", () => {
    const main = join(T, `clone${(n += 1)}`);
    const worktree = `${main}-hades`;
    const git = (...args: string[]): void => {
      const res = run("git", args);
      if (res.status !== 0) throw new Error(res.stderr);
    };
    git("init", "-q", "-b", "develop", main);
    git("-C", main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
    git("-C", main, "worktree", "add", "-q", "-B", "hades/local", worktree);
    const r = rig({ worktree, dockerVolumes: ["hades_pg"] });
    const plan = planUninstall(r.ctx, r.data, true);
    expect(applyPlan(plan, () => {})).toEqual([]);
    expect(existsSync(worktree)).toBe(false);
    expect(run("git", ["-C", main, "branch", "--list", "hades/local"]).stdout.trim()).toBe("");
    expect(existsSync(join(main, ".git"))).toBe(true);
    expect(existsSync(r.data)).toBe(false);
    expect(readdirSync(r.registry)).toEqual(["packs"]);
    expect(r.calls).toContain("docker compose -p hades down --remove-orphans -v");
    expect(r.calls).toContain("docker volume rm hades_pg");
  });

  test("--purge nunca apaga worktree com mudança, nem o clone principal no lugar do worktree", () => {
    const main = join(T, `clone${(n += 1)}`);
    const worktree = `${main}-hades`;
    run("git", ["init", "-q", "-b", "develop", main]);
    run("git", ["-C", main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
    run("git", ["-C", main, "worktree", "add", "-q", "-B", "hades/local", worktree]);
    writeFileSync(join(worktree, "rascunho.txt"), "não commitado\n");
    const dirty = rig({ worktree });
    const plan = planUninstall(dirty.ctx, dirty.data, true);
    applyPlan(plan, () => {});
    expect(existsSync(join(worktree, "rascunho.txt"))).toBe(true);
    expect(plan.kept.some((k) => k.includes("não commitada"))).toBe(true);

    const onMain = rig({ worktree: main });
    const mainPlan = planUninstall(onMain.ctx, onMain.data, true);
    applyPlan(mainPlan, () => {});
    expect(existsSync(join(main, ".git"))).toBe(true);
    expect(mainPlan.kept.some((k) => k.includes("clone principal"))).toBe(true);
  });

  test("--purge nunca apaga o $D que contém o worktree, com ou sem mudança", () => {
    for (const dirty of [true, false]) {
      const r = rig();
      const main = join(T, `clone${(n += 1)}`);
      const worktree = join(r.data, "wt");
      run("git", ["init", "-q", "-b", "develop", main]);
      run("git", ["-C", main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
      expect(run("git", ["-C", main, "worktree", "add", "-q", "-B", "hades/local", worktree]).status).toBe(0);
      writeFileSync(join(r.data, "env.sh"), `W="${worktree}"\nHADES_ID=""\n`);
      if (dirty) writeFileSync(join(worktree, "rascunho.txt"), "não commitado\n");
      const plan = planUninstall(r.ctx, r.data, true);
      applyPlan(plan, () => {});
      expect(existsSync(join(worktree, "rascunho.txt"))).toBe(dirty);
      expect(existsSync(join(r.data, "env.sh"))).toBe(true);
      expect(plan.kept.some((k) => k.includes("contém") && k.includes(worktree))).toBe(true);
      // sem o worktree lá dentro, rodar de novo termina o serviço
      if (!dirty) {
        applyPlan(planUninstall(r.ctx, r.data, true), () => {});
        expect(existsSync(r.data)).toBe(false);
      }
    }
  });

  test("--purge nunca apaga o $D que contém o clone principal ou o $D de outra instância", () => {
    const r = rig();
    const main = join(r.data, "clone");
    const worktree = join(r.home, "wt");
    run("git", ["init", "-q", "-b", "develop", main]);
    run("git", ["-C", main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
    expect(run("git", ["-C", main, "worktree", "add", "-q", "-B", "hades/local", worktree]).status).toBe(0);
    writeFileSync(join(r.data, "env.sh"), `W="${worktree}"\nHADES_ID=""\n`);
    applyPlan(planUninstall(r.ctx, r.data, true), () => {});
    expect(existsSync(join(main, ".git"))).toBe(true);

    const host = rig();
    const other = join(host.data, "outra-data");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "env.sh"), 'HADES_ID="outra"\n');
    writeFileSync(join(host.registry, "instances", "outra"), `${other}\n`);
    applyPlan(planUninstall(host.ctx, host.data, true), () => {});
    expect(existsSync(join(other, "env.sh"))).toBe(true);
  });

  test("--purge: volumes que o compose down -v já levou não viram aviso; os que sobraram saem", () => {
    for (const survivors of [[], ["hades_avulso"]]) {
      const r = rig();
      let volumes = ["hades_pg", ...survivors];
      const calls: string[] = [];
      const exec: UninstallContext["exec"] = (command, args) => {
        if (command !== "docker") return r.ctx.exec(command, args);
        calls.push(args.join(" "));
        if (args[0] === "ps") return { status: 0, stdout: "abc123\n" };
        if (args[0] === "compose") volumes = survivors;
        if (args[1] === "ls") return { status: 0, stdout: volumes.map((v) => `${v}\n`).join("") };
        if (args[1] === "rm" && args.slice(2).some((v) => !volumes.includes(v))) return { status: 1, stdout: "" };
        return { status: 0, stdout: "" };
      };
      const ctx = { ...r.ctx, exec };
      expect(applyPlan(planUninstall(ctx, r.data, true), () => {})).toEqual([]);
      expect(calls.filter((c) => c.startsWith("volume rm"))).toEqual(survivors.map((v) => `volume rm ${v}`));
    }
  });

  test("looksLikeDataDir recusa HOME, a skill, o worktree e pasta sem env.sh", () => {
    const r = rig();
    const ctx = { home: r.home, skillDir: SKILL };
    expect(looksLikeDataDir(r.data, ctx, "")).toBe(true);
    expect(looksLikeDataDir(r.home, ctx, "")).toBe(false);
    expect(looksLikeDataDir(SKILL, ctx, "")).toBe(false);
    expect(looksLikeDataDir(r.data, ctx, r.data)).toBe(false);
    rmSync(join(r.data, "env.sh"));
    expect(looksLikeDataDir(r.data, ctx, "")).toBe(false);
  });
});
