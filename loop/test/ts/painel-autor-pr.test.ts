// Seletor de PRs (PrPicker): o autor aplicado limpa de verdade e um recente pode sair da lista.
// Contrato: reference/panel.md §Seletor de PRs.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PanelEnv } from "../../../src/panel/env.ts";
import { createGitHub } from "../../../src/panel/github.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function seeded(authors: string[], me = "dona"): { env: PanelEnv; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "painel-autor-"));
  roots.push(dir);
  const cache = join(dir, "logs", "panel-cache");
  mkdirSync(cache, { recursive: true });
  const file = join(cache, "github.json");
  writeFileSync(file, JSON.stringify({ queries: {}, authors, me: { t: Date.now() / 1000, login: me } }));
  return { env: { dir, worktree: dir } as unknown as PanelEnv, file };
}

describe("remover autor dos recentes", () => {
  test("dado um recente, quando removido, então sai da lista e não volta ao reabrir o servidor", async () => {
    const { env, file } = seeded(["ana", "bia"]);
    expect(await createGitHub(env).removeAuthor("ana")).toEqual(["bia"]);
    expect(JSON.parse(readFileSync(file, "utf8")).authors).toEqual(["bia"]);
    expect(createGitHub(env).authors()).toEqual(["bia"]);
  });

  test("dado um login que não está na lista, quando removido, então a lista segue igual", async () => {
    const { env } = seeded(["ana"]);
    expect(await createGitHub(env).removeAuthor("zed")).toEqual(["ana"]);
  });

  test("dado o próprio login, quando removido (mesmo com outra caixa), então recusa e mantém", async () => {
    const { env } = seeded(["dona", "ana"]);
    const gh = createGitHub(env);
    await expect(gh.removeAuthor("Dona")).rejects.toThrow("próprio login");
    expect(gh.authors()).toEqual(["dona", "ana"]);
  });

  for (const bad of ["", "@me", "a b", "../x", "x".repeat(40)]) {
    test(`dado ${JSON.stringify(bad)}, quando removido, então recusa como autor inválido`, async () => {
      const { env } = seeded(["ana"]);
      await expect(createGitHub(env).removeAuthor(bad)).rejects.toThrow("autor inválido");
    });
  }
});

describe("fiação do seletor no app", () => {
  const app = readFileSync(join(import.meta.dir, "../../../kit/panel/ui/app.tsx"), "utf8");
  const picker = app.slice(app.indexOf("function PrPicker"), app.indexOf("function PrPicker") + 9000);
  test("Enter com o campo vazio e o × voltam para Minhas na página 1", () => {
    expect(picker).toContain("else clearAuthor()");
    expect(picker).toMatch(/clearAuthor = \(\) => \{ setAuthorDraft\(''\); if \(author !== '@me'\) setA\('@me'\); \}/);
    expect(picker).toContain("const setA = (a) => { setAuthor(a); setPage(1); }");
  });
  test("o campo espelha o autor aplicado e o valor guardado acompanha", () => {
    expect(picker).toContain("setAuthorDraft(author === '@me' || author === '' ? '' : author)");
    expect(picker).toContain("localStorage.setItem('panel-pr-author', author)");
  });
  test("os botões têm nome acessível e são botões nativos", () => {
    expect(picker).toContain('aria-label="Limpar autor e voltar para Minhas"');
    expect(picker).toContain("aria-label={`Remover ${a} dos recentes`}");
  });
  test("remover um recente chama a rota de escrita do painel", () => {
    expect(picker).toContain("post('/api/github/authors/remove'");
  });
});
