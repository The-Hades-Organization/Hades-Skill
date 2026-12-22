// Edição que sobrevive à troca de menu do painel: nota, texto livre, documento do canvas e rascunhos. Trocar de menu só muda o hash e
// desmonta a página (o beforeunload não dispara), então cada ponto onde a edição ficava só em memória tem o seu teste. Os .tsx são scripts
// de navegador: rodam aqui sobre um React mínimo, com fetch e relógio falsos, sem rede nem DOM.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as note from "../../../src/lib/canvas-note";
import "../../../kit/panel/ui/argos/logic.tsx";

type Tree = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type FakeResponse = { status: number; json(): Promise<unknown> };
type Call = { url: string; init: { method: string; body?: string } };
interface Deps {
  fetch: (url: string, init: Call["init"]) => Promise<FakeResponse>;
  now: () => number;
  model: { note: typeof note };
  onTextChange?: (id: string, data: { text: string; style: string }) => void;
  onRemove?: (id: string) => void;
}
interface Api {
  NoteCardHost(props: { id: string; name: string; client: unknown; model: unknown; deps: Deps }): unknown;
  TextBody(props: { id: string; data: Record<string, unknown>; model: unknown; deps: Deps }): unknown;
  createNoteClient(deps: Deps, model: unknown): unknown;
}
interface Ledger {
  leave(job: { canvasId: string; flush(): Promise<void>; clean(): boolean; snapshot(): { doc: object; base: object | undefined } | undefined; dispose(): void }): Promise<void>;
  settled(): Promise<void>;
  take(canvasId: string): { doc: object; base: object | undefined } | undefined;
  keepDrafts(kept: { balloon: object; composer: object }): void;
  drafts(): { balloon: object; composer: object };
}

const g = globalThis as unknown as Record<string, unknown>;
const model = { note };
let Api: Api;
let makeLedger: () => Ledger;

const createElement = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Tree => ({ type, props: props ?? {}, children });

function mount<P>(component: (props: P) => unknown, initial: P) {
  const slots: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const effects: { deps?: readonly unknown[]; cleanup?: void | (() => void) }[] = [];
  const callbacks: { deps: readonly unknown[]; fn: unknown }[] = [];
  let tree: unknown = null;
  let dirty = false;
  let cursor = 0, refCursor = 0, effectCursor = 0, callbackCursor = 0;
  const pending: (() => void)[] = [];
  const sameDeps = (a?: readonly unknown[], b?: readonly unknown[]): boolean => !!a && !!b && a.length === b.length && a.every((d, n) => Object.is(d, b[n]));
  g.React = {
    createElement,
    useState: (init: unknown) => {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? (init as () => unknown)() : init;
      return [slots[i], (next: unknown) => {
        const value = typeof next === "function" ? (next as (prev: unknown) => unknown)(slots[i]) : next;
        if (Object.is(value, slots[i])) return;
        slots[i] = value;
        dirty = true;
      }];
    },
    useRef: (init: unknown) => (refs[refCursor] ??= { current: init }, refs[refCursor++] as { current: unknown }),
    useCallback: (fn: unknown, deps: readonly unknown[]) => {
      const i = callbackCursor++;
      if (!callbacks[i] || !sameDeps(callbacks[i]?.deps, deps)) callbacks[i] = { deps, fn };
      return callbacks[i]?.fn;
    },
    useEffect: (fn: () => void | (() => void), deps?: readonly unknown[]) => {
      const i = effectCursor++;
      const prev = effects[i];
      if (prev && sameDeps(prev.deps, deps)) return;
      pending.push(() => {
        if (typeof prev?.cleanup === "function") prev.cleanup();
        effects[i] = { deps, cleanup: fn() };
      });
    },
  };
  const render = (): void => {
    cursor = 0; refCursor = 0; effectCursor = 0; callbackCursor = 0;
    tree = component(initial);
    for (const run of pending.splice(0)) run();
  };
  const settle = (): void => {
    render();
    while (dirty) { dirty = false; render(); }
  };
  settle();
  return {
    get tree(): Tree { return tree as Tree; },
    settle,
    unmount(): void { for (const e of effects) if (typeof e?.cleanup === "function") e.cleanup(); },
  };
}

const flushPromises = async (view: { settle(): void }): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  view.settle();
};
const findAll = (tree: unknown, match: (el: Tree) => boolean): Tree[] => {
  const hits: Tree[] = [];
  const walk = (t: unknown): void => {
    if (typeof t !== "object" || t === null || !("children" in t)) return;
    const el = t as Tree;
    if (match(el)) hits.push(el);
    for (const child of el.children) walk(child);
  };
  walk(tree);
  return hits;
};

const reply = (status: number, body: unknown): FakeResponse => ({ status, json: async () => body });
function fakeFetch(handler: (call: Call) => FakeResponse) {
  const calls: Call[] = [];
  return { calls, fn: (url: string, init: Call["init"]): Promise<FakeResponse> => { calls.push({ url, init }); return Promise.resolve(handler({ url, init })); } };
}

beforeAll(async () => {
  // O sufixo força uma avaliação própria: outros arquivos de teste importam o mesmo script e apagam o global no afterAll.
  // @ts-expect-error script de navegador: publica em globalThis, o import é só pelo efeito
  await import("../../../kit/panel/ui/argos/types-user.tsx?saida-edicao");
  Api = g.ArgosTypesUser as Api;
  makeLedger = (g.ArgosLogic as { createLeaveLedger: () => Ledger }).createLeaveLedger;
});
afterAll(() => {
  delete g.ArgosNodeNote;
});

// ---------- nota ----------
describe("nota: rascunho ao desmontar", () => {
  const NOTE_URL = "/api/canvas-notes/nota-a";
  let seen: { editor: { setLocked?: (locked: boolean) => void; draft: string; onEdit(d: string): void } };
  beforeEach(() => {
    g.ArgosNodeNote = { NoteCard: (props: object) => { seen = props as typeof seen; return null; } };
  });

  /** Servidor falso: GET devolve o texto gravado, PUT responde `put`. */
  const server = (put: () => FakeResponse) => fakeFetch(({ init }) => (init.method === "PUT" ? put() : reply(200, { name: "nota-a", text: "oi", rev: "r1" })));
  const mountNote = async (f: ReturnType<typeof fakeFetch>) => {
    const deps: Deps = { fetch: f.fn, now: () => 1, model };
    const client = Api.createNoteClient(deps, model);
    const view = mount(Api.NoteCardHost as (p: unknown) => unknown, { id: "n1", name: "nota-a", client, model, deps });
    await flushPromises(view);
    return view;
  };
  const edit = (view: { readonly tree: Tree; settle(): void }, draft: string): void => {
    (view.tree.props.editor as { onEdit(d: string): void }).onEdit(draft);
    view.settle();
  };
  const puts = (f: ReturnType<typeof fakeFetch>): Call[] => f.calls.filter((c) => c.init.method === "PUT" && c.url === NOTE_URL);

  test("dado rascunho antes do prazo da gravação automática, quando a nota desmonta, então o texto vai para a rota", async () => {
    const f = server(() => reply(200, { ok: true, rev: "r2" }));
    const view = await mountNote(f);
    edit(view, "oi, editado");
    view.unmount();
    expect(puts(f).map((c) => JSON.parse(c.init.body ?? "{}"))).toEqual([{ text: "oi, editado", rev: "r1" }]);
  });

  test("dado nota sem edição, quando desmonta, então não grava", async () => {
    const f = server(() => reply(200, { ok: true, rev: "r2" }));
    const view = await mountNote(f);
    view.unmount();
    expect(puts(f)).toHaveLength(0);
  });

  test("dado nota bloqueada com rascunho, quando desmonta, então não grava", async () => {
    const f = server(() => reply(200, { ok: true, rev: "r2" }));
    const view = await mountNote(f);
    edit(view, "oi, editado");
    (view.tree.props.editor as { setLocked(locked: boolean): void }).setLocked(true);
    view.unmount();
    expect(puts(f)).toHaveLength(0);
  });

  test("dado gravação de saída que falha, quando a nota monta de novo, então o rascunho volta no editor", async () => {
    const f = server(() => reply(500, { error: "x", code: "note_unreachable" }));
    const first = await mountNote(f);
    edit(first, "texto que o servidor não aceitou");
    first.unmount();
    await flushPromises(first);
    const second = await mountNote(f);
    const editor = second.tree.props.editor as { draft: string; dirty: boolean };
    expect(editor.draft).toBe("texto que o servidor não aceitou");
    expect(editor.dirty).toBe(true);
  });

  test("dado gravação de saída que passa, quando a nota monta de novo, então não restaura rascunho velho", async () => {
    const f = server(() => reply(200, { ok: true, rev: "r2" }));
    const first = await mountNote(f);
    edit(first, "gravado na saída");
    first.unmount();
    await flushPromises(first);
    const second = await mountNote(f);
    expect((second.tree.props.editor as { draft: string }).draft).toBe("oi");
  });
});

// ---------- texto livre ----------
describe("texto livre: edição ao desmontar", () => {
  const mountText = (over: Partial<Deps>) => mount(Api.TextBody as (p: unknown) => unknown, { id: "t1", data: { text: "oi", style: "label" }, model, deps: { fetch: fakeFetch(() => reply(404, {})).fn, now: () => 1, model, ...over } });
  const open = (view: ReturnType<typeof mountText>, value: string): void => {
    (view.tree.props.onDoubleClick as () => void)();
    view.settle();
    const area = findAll(view.tree, (el) => el.type === "textarea")[0] as Tree;
    (area.props.onChange as (e: { target: { value: string } }) => void)({ target: { value } });
    view.settle();
  };

  test("dado texto em edição sem blur, quando o nó desmonta, então o texto é aplicado ao host", () => {
    const changes: unknown[] = [];
    const view = mountText({ onTextChange: (id, data) => changes.push([id, data]) });
    open(view, "texto novo");
    view.unmount();
    expect(changes).toEqual([["t1", { text: "texto novo", style: "label" }]]);
  });

  test("dado edição esvaziada, quando o nó desmonta, então pede ao host para apagar o nó", () => {
    const removed: string[] = [];
    const view = mountText({ onTextChange: () => undefined, onRemove: (id) => removed.push(id) });
    open(view, "");
    view.unmount();
    expect(removed).toEqual(["t1"]);
  });

  test("dado edição já aplicada pelo blur, quando desmonta, então não aplica de novo", () => {
    const changes: unknown[] = [];
    const view = mountText({ onTextChange: (id, data) => changes.push([id, data]) });
    open(view, "texto novo");
    ((findAll(view.tree, (el) => el.type === "textarea")[0] as Tree).props.onBlur as () => void)();
    view.settle();
    view.unmount();
    expect(changes).toHaveLength(1);
  });

  test("dado Esc, quando desmonta, então a edição cancelada não é aplicada", () => {
    const changes: unknown[] = [];
    const view = mountText({ onTextChange: () => changes.push(1) });
    open(view, "texto novo");
    ((findAll(view.tree, (el) => el.type === "textarea")[0] as Tree).props.onKeyDown as (e: { key: string }) => void)({ key: "Escape" });
    view.settle();
    view.unmount();
    expect(changes).toEqual([]);
  });

  test("dado texto acima do teto, quando desmonta, então não aplica (o erro de tamanho vale também na saída)", () => {
    const changes: unknown[] = [];
    const view = mountText({ onTextChange: () => changes.push(1) });
    open(view, "a".repeat(2001));
    view.unmount();
    expect(changes).toEqual([]);
  });
});

// ---------- documento do canvas ----------
describe("documento: registro de saída da página", () => {
  const doc = (n: number) => ({ v: 1, rev: n });
  const job = (over: Partial<Parameters<Ledger["leave"]>[0]> = {}) => ({
    canvasId: "default", flush: async () => undefined, clean: () => true, snapshot: () => ({ doc: doc(2), base: doc(1) }), dispose: () => undefined, ...over,
  });

  test("dado envio de saída que passa, então não guarda nada e larga o gravador", async () => {
    const ledger = makeLedger();
    let disposed = 0;
    await ledger.leave(job({ dispose: () => { disposed++; } }));
    expect(ledger.take("default")).toBeUndefined();
    expect(disposed).toBe(1);
  });

  test("dado envio de saída que falha, então guarda o documento e a base para a próxima montagem, uma vez só", async () => {
    const ledger = makeLedger();
    await ledger.leave(job({ clean: () => false }));
    expect(ledger.take("default")).toEqual({ doc: doc(2), base: doc(1) });
    expect(ledger.take("default")).toBeUndefined();
  });

  test("dado documento guardado de outro canvas, então a montagem deste canvas não o recebe", async () => {
    const ledger = makeLedger();
    await ledger.leave(job({ canvasId: "outro", clean: () => false }));
    expect(ledger.take("default")).toBeUndefined();
    expect(ledger.take("outro")).toBeDefined();
  });

  test("dado PUT de saída em andamento, quando a página volta, então settled só resolve depois do envio", async () => {
    const ledger = makeLedger();
    let finish: () => void = () => undefined;
    const events: string[] = [];
    const leaving = ledger.leave(job({ flush: () => new Promise<void>((resolve) => { finish = () => { events.push("put"); resolve(); }; }) }));
    const back = ledger.settled().then(() => events.push("leitura"));
    await Promise.resolve();
    expect(events).toEqual([]);
    finish();
    await leaving;
    await back;
    expect(events).toEqual(["put", "leitura"]);
  });

  test("dado nó que aplica o texto ao sair, então o flush já enxerga a edição (a limpeza dos filhos roda antes dele)", async () => {
    const ledger = makeLedger();
    const order: string[] = [];
    const leaving = ledger.leave(job({ flush: async () => { order.push("flush"); } }));
    order.push("filho aplica o texto"); // a limpeza do filho roda no mesmo ciclo síncrono da desmontagem
    await leaving;
    expect(order).toEqual(["filho aplica o texto", "flush"]);
  });

  test("dado flush que rejeita, então trata como não gravado e ainda larga o gravador", async () => {
    const ledger = makeLedger();
    let disposed = 0;
    await ledger.leave(job({ flush: () => Promise.reject(new Error("rede")), dispose: () => { disposed++; } }));
    expect(ledger.take("default")).toBeDefined();
    expect(disposed).toBe(1);
  });

  test("dado rascunhos do balão e do compositor, então sobrevivem entre montagens e começam vazios", () => {
    const ledger = makeLedger();
    expect(ledger.drafts()).toEqual({ balloon: {}, composer: {} });
    ledger.keepDrafts({ balloon: { a1: "oi" }, composer: { t1: "ls" } });
    expect(ledger.drafts()).toEqual({ balloon: { a1: "oi" }, composer: { t1: "ls" } });
  });
});

// ---------- fiação na página ----------
describe("página do Argos: fiação da saída", () => {
  const page = readFileSync(join(import.meta.dir, "../../../kit/panel/ui/pages/argos.tsx"), "utf8");

  test("a desmontagem passa pelo registro de saída, sem dispose logo depois do flush", () => {
    expect(page).toContain("LEAVE.leave(");
    expect(page).not.toContain("saver.flush({ leaving: true }).then(() => saver.dispose())");
  });

  test("a leitura do documento espera o envio de saída e reaplica o que ficou sem gravar", () => {
    expect(page).toContain("await LEAVE.settled()");
    expect(page).toContain("LEAVE.take(");
  });

  test("os rascunhos do balão e do compositor nascem do registro e voltam a ele na saída", () => {
    expect(page).toContain("useState(() => LEAVE.drafts().balloon)");
    expect(page).toContain("useState(() => LEAVE.drafts().composer)");
    expect(page).toContain("LEAVE.keepDrafts(");
  });
});
