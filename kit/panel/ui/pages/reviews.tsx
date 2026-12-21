/* Página Revisões (#/reviews): usa a base (ui/app.js) pelo HadesCore e se registra pelo registerPage dela.
 * O formulário no topo (PRs à esquerda, como revisar à direita); as revisões em curso como fios; o histórico como lista. */
(() => {
const { useState, useEffect, useCallback, useId, useRef, I, cn, dur, post, getJSON, Button, Badge, Card, CardHeader, CardContent, Switch,
  Field, Skeleton, Mono, Tip, Empty, Sheet, useApp, ago, Segmented, PrPicker, renderMd, modelLabel, Loading, Fio,
  LinhaDeEstado, useTourPreview, ExampleSeal, Input, CopyButton, errDesc } = HadesCore;

const REVIEW_CMD = { 'review-pr': ['/review-pr', 'Uma sessão revisa sozinha. Rápido e barato.'],
  'review-agents': ['/review-agents', 'Subagentes review-* em paralelo, depois a coerência. Mais profundo e bem mais caro.'] };
const VERDICT = { red: ['Bloqueia', 'text-bad', I.OctagonX], yellow: ['Pede ajustes', 'text-warn', I.TriangleAlert], green: ['Aprova', 'text-ok', I.CircleCheck] };
const EFFORT = { low: 'baixo', medium: 'médio', high: 'alto' };
const FASE_ROTULO = { fila: 'na fila', fetch: 'buscando a PR', checkout: 'preparando o worktree', 'revisão': 'revisando', 'publicação': 'publicando' };
const faseDe = (r) => r.fase ? FASE_ROTULO[r.fase] || r.fase : 'iniciando';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const usd = (v) => 'US$ ' + v.toFixed(2).replace('.', ',');
const tok = (v) => v == null ? '—' : v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace('.', ',') + 'M' : v >= 1000 ? Math.round(v / 1000) + 'k' : String(v);
const tokTotal = (t) => t ? (t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0) : null;
const tokTip = (r) => [`entrada ${tok(r.tokens.input)} · saída ${tok(r.tokens.output)}`, `cache lido ${tok(r.tokens.cacheRead)} · cache escrito ${tok(r.tokens.cacheWrite)}`,
  ...Object.entries(r.tokensByModel || {}).map(([m, v]) => `${modelLabel(m)}: ${tok(tokTotal(v))}${v.costUsd != null ? ' · ' + usd(v.costUsd) : ''}`)].join(' · ');
const cap1 = (x) => x ? x[0].toUpperCase() + x.slice(1) : x;
const cmdName = (r) => REVIEW_CMD[r.cmd]?.[0] || r.cmd;
const howLine = (r) => `${cmdName(r)} · ${cap1(r.model)} · esforço ${EFFORT[r.effort] || r.effort}`;
const ICON_LINK = 'inline-flex h-7 shrink-0 items-center justify-center gap-1 px-1.5 t-meta-em text-muted-foreground transition-colors hover:bg-hover hover:text-foreground outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:h-11';

function ReviewReport({ open, onClose, r }) {
  const [x, setX] = useState(null);
  useEffect(() => { if (!open || !r) return; setX(null); getJSON(`/api/review/report?id=${encodeURIComponent(r.id)}`).then(setX).catch((e) => setX({ error: e.message })); }, [open, r]);
  return <Sheet open={open} onClose={onClose} wide title={r ? `Relatório de #${r.pr} · ${cmdName(r)}` : ''} description={x?.file || ''}>
    <div className="px-6 py-5 max-md:px-4">
      {!x ? <div className="grid max-w-[70ch] gap-3" aria-busy="true" aria-label="Carregando o relatório">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-4" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div> : x.error ? <Empty icon={I.CircleX} title="Não foi possível ler o relatório">
        {x.error}
      </Empty> : !x.text ? <Empty icon={I.FileX} title="Sem relatório">
        A sessão falhou ou não terminou: veja a execução.
      </Empty> : <article className="md max-w-[70ch]" dangerouslySetInnerHTML={{ __html: renderMd(x.text) }} />}
    </div>
  </Sheet>;
}

// rótulo + controle numa linha; o Segmented não recebe aria-label, então o grupo leva o nome
function Opcao({ label, children, hint }) {
  const id = useId();
  return <div role="group" aria-labelledby={id} className="grid gap-1.5">
    <span id={id} className="t-label text-muted-foreground">
      {label}
    </span>
    {children}
    {hint ? <span className="t-meta text-muted-foreground">
      {hint}
    </span> : null}
  </div>;
}

// quantas das n entram já e quantas esperam vaga, dado o teto de paralelismo e o que já roda (sem teto conhecido: não divide)
const dividirLote = (n, maxParallel, rodando) => {
  if (!maxParallel) return null;
  const entram = Math.min(n, Math.max(0, maxParallel - rodando));
  return { entram, fila: n - entram };
};
const resumoLote = (n, maxParallel, rodando) => {
  const d = dividirLote(n, maxParallel, rodando);
  return d && d.fila ? `${d.entram} entram já, ${plural(d.fila, 'fica', 'ficam')} na fila` : null;
};

function ComoRevisar({ cmd, setCmd, model, setModel, effort, setEffort, postGh, setPostGh, nums, busy, launch, example, maxParallel, rodando }) {
  return <Card className="h-fit xl:sticky xl:top-20" data-tour-step-id="reviews-como">
    <CardHeader title="Como revisar" />
    <CardContent className="grid gap-4">
      <Opcao label="Comando" hint={REVIEW_CMD[cmd][1]}>
        <Segmented value={cmd} onChange={setCmd} className="justify-self-start font-mono" items={Object.entries(REVIEW_CMD).map(([v, [l]]) => ({ value: v, label: l }))} />
      </Opcao>
      <div className="flex flex-wrap gap-x-6 gap-y-4">
        <Opcao label="Modelo" hint="Opus é mais profundo e mais caro; Sonnet, mais rápido.">
          <Segmented value={model} onChange={setModel} items={[{ value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }]} />
        </Opcao>
        <Opcao label="Esforço" hint="Quanto mais alto, mais a sessão investiga e mais custa.">
          <Segmented value={effort} onChange={setEffort} items={Object.entries(EFFORT).map(([v, l]) => ({ value: v, label: cap1(l) }))} />
        </Opcao>
        <span className="basis-full t-meta text-muted-foreground">Padrões em Configurações → Revisão de PR alheia.</span>
      </div>
      <div className="border-t">
        <Field label="Publicar nas PRs" hint="Um review por PR, só comentário, in-line. Desligado: o relatório fica só aqui.">
          <Switch checked={postGh} onChange={setPostGh} label="Publicar nas PRs" />
        </Field>
      </div>
      <p className="t-body" aria-live="polite">
        {nums.length ? <>
          <Mono className="t-label">{nums.map((n) => '#' + n).join(' ')}</Mono>
          <span className="text-muted-foreground tnum">{` · ${plural(nums.length, 'selecionada', 'selecionadas')}${maxParallel ? ` · até ${maxParallel} em paralelo` : ''}`}</span>
          {resumoLote(nums.length, maxParallel, rodando) ? <span className="block t-meta text-muted-foreground">{resumoLote(nums.length, maxParallel, rodando)}</span> : null}
        </> : <span className="text-muted-foreground">{`Marque as PRs na lista${maxParallel ? ` · até ${maxParallel} em paralelo` : ''}.`}</span>}
      </p>
      <Button icon={postGh ? I.Send : I.ScanSearch} loading={busy} disabled={!nums.length || example} onClick={launch}>
        {(nums.length ? `Revisar ${plural(nums.length, 'PR', 'PRs')}` : 'Revisar') + (postGh ? ' e publicar' : '')}
      </Button>
    </CardContent>
  </Card>;
}

// Loop de revisão (`hades review --loop`): o status e as últimas rodadas vêm de /api/reviews/loop. O consumo é o equivalente em
// API que cada revisão gravou, e o % das janelas de 5 h e semanal é o medido antes e depois da rodada (sem coleta, não aparece).
// Iniciar é a ação `review-loop` (um job que roda a CLI); Simular roda `--dry-run` e mostra o plano; Parar grava o pedido.
// O formulário e a validação vêm de review-loop-logic.tsx (window.ReviewLoopLogic), o mesmo arquivo que o teste usa.
const RL = window.ReviewLoopLogic;
const rodadaDe = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}Z`;
const JANELA = { five: '5 h', seven: 'semana' };
const LOOP_OUTCOME = { revisada: 'revisou', 'sem-mudanca': 'sem mudança', pausada: 'pausada pelo limite de uso', 'escopo-vazio': 'escopo vazio', erro: 'falha na busca' };
const LOOP_STOP = { rodadas: 'atingiu o número de rodadas', ate: 'passou do horário de parada', comando: 'parado pelo comando', 'escopo-vazio': 'nenhuma PR aberta no escopo' };
function estadoDoLoop(loop) {
  const st = loop.status;
  if (!loop.active) return st && st.reason ? `parado (${LOOP_STOP[st.reason] || LOOP_OUTCOME[st.reason] || st.reason})` : 'parado';
  if (st && st.state === 'pausada') return 'pausado pelo limite de uso' + (st.nextAt ? `, confere de novo às ${st.nextAt.slice(11, 16)}Z` : '');
  return st && st.nextAt ? `dormindo até ${st.nextAt.slice(11, 16)}Z (rodada ${st.round + 1})` : st ? `rodando a rodada ${st.round}` : 'rodando';
}
const usoDaRodada = (u) => Object.entries(u || {}).filter(([, v]) => v && v.before != null).map(([j, v]) => `${JANELA[j] || j} ${v.before}%→${v.after == null ? '?' : v.after + '%'}`).join(' · ');

// rótulo, controle e a linha de ajuda ou de erro; o erro é anunciado e liga ao campo por aria-describedby
function CampoDoLoop({ label, hint, error, children }) {
  const id = useId();
  return <div className="grid min-w-0 gap-1.5">
    <label htmlFor={id} className="t-label text-muted-foreground">{label}</label>
    {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': id + '-d' })}
    <span id={id + '-d'} className={cn('t-meta', error ? 'text-bad' : 'text-muted-foreground')} role={error ? 'alert' : undefined}>
      {error || hint || '\u00a0'}
    </span>
  </div>;
}

const LoopSwitch = ({ label, hint, checked, onChange, disabled }) => <Field label={label} hint={hint}>
  <Switch checked={checked} onChange={onChange} label={label} disabled={disabled} />
</Field>;

const ESCOPO = [{ value: 'requested', label: 'Pedidas a mim' }, { value: 'author', label: 'De um autor' }, { value: 'prs', label: 'PRs escolhidas' }];

function FormularioDoLoop({ defaults, example, onStarted, onCancel }) {
  const { toast, confirm, openJob } = useApp();
  const [f, setF] = useState(() => RL.initial());
  const [tocado, setTocado] = useState(false);
  const [busy, setBusy] = useState(null);
  const [plano, setPlano] = useState(null);
  const caixa = useRef(null);
  // quem abriu pelo teclado continua no formulário: o foco vai ao escopo
  useEffect(() => { caixa.current?.querySelector('[role=tab][aria-selected=true], [role=tab], input')?.focus(); }, []);
  const put = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setPlano(null); };
  const txt = (k) => (e) => put(k)(e.target.value);
  const errors = RL.validate(f);
  const erros = Object.keys(errors).length;
  // erro só depois de o dono mexer no campo ou tentar iniciar: o formulário não nasce vermelho
  const err = (k) => (tocado || f[k] ? errors[k] : undefined);
  const args = RL.argsOf(f);
  const every = f.every.trim() || (defaults ? `${defaults.everyMin}m` : 'o padrão');
  const run = async (dryRun) => {
    setTocado(true);
    if (erros) return;
    if (!dryRun && f.post && !(await confirm({ title: 'Iniciar o loop e publicar?', icon: I.Send, confirmLabel: 'Iniciar e publicar',
      description: `Revisa ${RL.scopeText(f)} a cada ${every} e publica um review por PR (só comentário, nunca aprova nem pede mudanças) a cada head novo, até você parar.\n\n${RL.preview(args)}` }))) return;
    setBusy(dryRun ? 'dry' : 'start');
    try {
      if (dryRun) setPlano(await post('/api/reviews/loop/dry-run', { args }));
      else {
        const r = await post('/api/action', { action: 'review-loop', args });
        toast({ kind: 'busy', title: 'Loop de revisão iniciado', desc: `${RL.scopeText(f)}, a cada ${every}.`, action: { label: 'Ver execução', icon: I.SquareTerminal, onClick: () => openJob(r.job) } });
        onStarted();
      }
    } catch (e) {
      if (dryRun) setPlano({ error: errDesc(e) });
      else toast({ kind: 'bad', title: 'Não foi possível iniciar o loop', desc: errDesc(e) });
    } finally { setBusy(null); }
  };
  return <form ref={caixa} className="grid gap-5" aria-label="Iniciar o loop de revisão" onSubmit={(e) => { e.preventDefault(); run(false); }}>
    <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
      <div className="grid content-start gap-4">
        <Opcao label="O que revisar">
          <Segmented label="Escopo do loop" value={f.scope} onChange={put('scope')} items={ESCOPO} className="justify-self-start" />
        </Opcao>
        {f.scope === 'author' ? <CampoDoLoop label="Autor (--author)" hint="Login do GitHub; PR sua é sempre pulada." error={err('author')}>
          {(a) => <Input {...a} value={f.author} onChange={txt('author')} placeholder="login" autoComplete="off" spellCheck={false} />}
        </CampoDoLoop> : f.scope === 'prs' ? <CampoDoLoop label="PRs (--pr)" hint="Números separados por espaço; rascunho entra." error={err('prs')}>
          {(a) => <Input {...a} value={f.prs} onChange={txt('prs')} placeholder="12 34" inputMode="numeric" autoComplete="off" />}
        </CampoDoLoop> : <p className="t-meta text-muted-foreground">As PRs abertas com revisão pedida a você (review-requested:@me).</p>}
        <div className="border-t">
          <LoopSwitch label="Publicar nas PRs" hint="Um review por head novo, só comentário. Desligado (--no-post): o relatório fica só aqui." checked={f.post} onChange={put('post')} />
          <LoopSwitch label="Revisão profunda (--deep)" hint="/review-agents: subagentes em paralelo. Bem mais caro." checked={f.deep} onChange={put('deep')} />
          <LoopSwitch label="Incluir rascunhos (--drafts)" hint={f.scope === 'prs' ? 'Com PRs escolhidas, rascunho já entra.' : 'Rascunho do escopo também é revisado.'} checked={f.drafts && f.scope !== 'prs'} onChange={put('drafts')} disabled={f.scope === 'prs'} />
          <LoopSwitch label="Pular as que já revisei (--skip-reviewed)" hint="PR com review seu, em qualquer head, fica de fora." checked={f.skipReviewed} onChange={put('skipReviewed')} />
        </div>
      </div>
      <div className="grid content-start gap-4">
        <div className="grid gap-x-4 gap-y-4 sm:grid-cols-2">
          <CampoDoLoop label="Intervalo (--every)" hint={`Padrão ${defaults ? defaults.everyMin + 'm' : 'das Configurações'}; de 1m a 24h.`} error={err('every')}>
            {(a) => <Input {...a} value={f.every} onChange={txt('every')} placeholder={defaults ? `${defaults.everyMin}m` : '30m'} autoComplete="off" spellCheck={false} />}
          </CampoDoLoop>
          <CampoDoLoop label="Máximo por rodada (--max)" hint="O excedente fica para a próxima." error={err('max')}>
            {(a) => <Input {...a} value={f.max} onChange={txt('max')} placeholder="sem limite" inputMode="numeric" autoComplete="off" />}
          </CampoDoLoop>
          <CampoDoLoop label="Parar às (--until)" hint="HH:MM no fuso desta máquina, ou data ISO." error={err('until')}>
            {(a) => <Input {...a} value={f.until} onChange={txt('until')} placeholder="sem horário" autoComplete="off" spellCheck={false} />}
          </CampoDoLoop>
          <CampoDoLoop label="Parar após (--rounds)" hint="Rodadas com revisão ou sem mudança." error={err('rounds')}>
            {(a) => <Input {...a} value={f.rounds} onChange={txt('rounds')} placeholder="sem limite" inputMode="numeric" autoComplete="off" />}
          </CampoDoLoop>
        </div>
        <details className="group border-t pt-3">
          <summary className="flex cursor-pointer items-center gap-1.5 t-label text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            <I.ChevronRight className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
            Avançado
          </summary>
          <div className="mt-3 grid gap-4">
            <CampoDoLoop label="Nota do canvas (--note)" hint="O resumo de cada rodada vai para esta nota do Argos." error={err('note')}>
              {(a) => <Input {...a} value={f.note} onChange={txt('note')} placeholder="nome da nota" autoComplete="off" />}
            </CampoDoLoop>
            <CampoDoLoop label="Clone (--wt)" hint="Outro clone do repositório. O card mostra só o loop do worktree do painel." error={err('wt')}>
              {(a) => <Input {...a} value={f.wt} onChange={txt('wt')} placeholder={defaults?.worktree || 'worktree do painel'} autoComplete="off" spellCheck={false} />}
            </CampoDoLoop>
            <div className="border-t">
              <LoopSwitch label="Terminais do herdr-core (--terminals)" hint="Só vale com o loop num terminal do herdr-core; iniciado daqui, avisa e revisa sem terminal." checked={f.terminals} onChange={put('terminals')} />
            </div>
          </div>
        </details>
      </div>
    </div>
    <div className="grid gap-1.5">
      <span className="t-label text-muted-foreground">Comando</span>
      <div className="flex min-w-0 items-start gap-1 bg-muted px-3 py-2">
        <code className="min-w-0 flex-1 break-all t-code">{RL.preview(args)}</code>
        <CopyButton text={RL.preview(args)} label="Copiar o comando" />
      </div>
    </div>
    {plano ? <div className="grid gap-1.5" aria-live="polite">
      <div className="flex items-center gap-2">
        <span className="t-label">Simulação</span>
        {plano.error ? <Badge variant="bad" icon={I.CircleX}>Recusada</Badge> : plano.timedOut ? <Badge variant="warn">Tempo esgotado</Badge> : plano.rc === 0 ? <Badge variant="ok" icon={I.CircleCheck}>Plano da rodada</Badge> : <Badge variant="bad" icon={I.CircleX}>{`Saiu com ${plano.rc}`}</Badge>}
        <Button variant="ghost" size="xs" className="ml-auto" onClick={() => setPlano(null)}>Fechar</Button>
      </div>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words bg-term p-2.5 t-code text-term-foreground scrollbar-thin">{plano.error || plano.output || 'A CLI não imprimiu nada.'}</pre>
    </div> : null}
    <div className="flex flex-wrap items-center gap-2" aria-live="polite">
      <Button type="submit" icon={f.post ? I.Send : I.Repeat} loading={busy === 'start'} disabled={!!busy || example || (tocado && erros > 0)}>
        {f.post ? 'Iniciar e publicar' : 'Iniciar o loop'}
      </Button>
      <Tip text="Roda uma rodada com --dry-run: busca as PRs e mostra o que revisaria e pularia, sem revisar nem publicar.">
        <Button variant="outline" icon={I.ListChecks} loading={busy === 'dry'} disabled={!!busy || example || (tocado && erros > 0)} onClick={() => run(true)}>Simular</Button>
      </Tip>
      <Button variant="ghost" onClick={onCancel} disabled={busy === 'start'}>Cancelar</Button>
      {tocado && erros ? <span className="t-meta text-bad">{erros === 1 ? 'Corrija o campo marcado.' : `Corrija os ${erros} campos marcados.`}</span> : null}
    </div>
  </form>;
}

function LoopDeRevisao({ loop, loopErr, reload, defaults, job, example }) {
  const { toast, confirm, openJob } = useApp();
  const [aberto, setAberto] = useState(false);
  const [parando, setParando] = useState(false);
  const active = !!loop?.active;
  useEffect(() => { if (active) setAberto(false); if (!active) setParando(false); }, [active]);
  const stop = async () => {
    if (!(await confirm({ title: 'Parar o loop de revisão?', icon: I.CircleStop, confirmLabel: 'Parar o loop',
      description: 'O loop encerra ao acordar, em poucos segundos; a revisão em curso termina antes. Nada já publicado é retirado.' }))) return;
    setParando(true);
    try {
      await post('/api/reviews/loop/stop', {});
      toast({ kind: 'ok', title: 'Parada pedida', desc: 'O loop encerra ao acordar.' });
      setTimeout(reload, 2500);
    } catch (e) { setParando(false); toast({ kind: 'bad', title: 'Não foi possível parar o loop', desc: errDesc(e) }); }
  };
  const summary = loop ? (parando && active ? 'parada pedida, encerra ao acordar' : estadoDoLoop(loop)) : undefined;
  const action = !loop ? null : active ? <>
    {job ? <Button variant="ghost" size="xs" icon={I.SquareTerminal} onClick={() => openJob(job.id)}>Ver a execução</Button> : null}
    <Button variant="outline" size="sm" icon={I.CircleStop} loading={parando} disabled={example} onClick={stop}>Parar o loop</Button>
  </> : aberto ? null : <Button variant="outline" size="sm" icon={I.Repeat} disabled={example} aria-expanded={aberto} onClick={() => setAberto(true)}>Iniciar o loop</Button>;
  const st = loop?.status;
  return <Card data-tour-step-id="reviews-loop">
    <CardHeader title="Loop de revisão" summary={summary} action={action} />
    <CardContent className="grid gap-4">
      {!loop ? loopErr ? <Empty icon={I.CircleX} title="Não foi possível ler o loop" tour={false}>
        <span className="inline-flex flex-wrap items-baseline gap-x-3">
          {loopErr}
          <Button variant="link" size="xs" className="h-auto px-0" onClick={reload}>Tentar de novo</Button>
        </span>
      </Empty> : <div className="grid gap-2" aria-busy="true" aria-label="Carregando o loop">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-1/3" />
      </div> : null}
      {active ? <div className="grid gap-1.5">
        <span className="t-label text-muted-foreground">{st?.since ? `Em curso desde ${rodadaDe(st.since)}${st.pid ? ` · pid ${st.pid}` : ''}` : 'Em curso'}</span>
        {st?.args ? <div className="flex min-w-0 items-start gap-1 bg-muted px-3 py-2">
          <code className="min-w-0 flex-1 break-all t-code">{RL.preview(st.args)}</code>
          <CopyButton text={RL.preview(st.args)} label="Copiar o comando" />
        </div> : <span className="t-meta text-muted-foreground">As opções não aparecem: o loop foi iniciado por uma versão que não as registrava.</span>}
      </div> : null}
      {loop && !active && aberto ? <FormularioDoLoop defaults={defaults} example={example} onCancel={() => setAberto(false)}
        onStarted={() => { setAberto(false); setTimeout(reload, 1500); setTimeout(reload, 5000); }} /> : null}
      {loop ? loop.rounds.length ? <ul className={cn('-mt-2', (active || aberto) && 'mt-0 border-t')}>
        {loop.rounds.map((g) => <li key={g.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b py-3 last:border-b-0">
          <Mono className="shrink-0 t-label">{'#' + g.round + ' · ' + rodadaDe(g.startedAt)}</Mono>
          <span className="min-w-0 flex-1 truncate t-body">{(LOOP_OUTCOME[g.outcome] || g.outcome) + (g.reviewed ? ` · ${plural(g.reviewed, 'PR revisada', 'PRs revisadas')}` : '') + (g.skipped ? ` · ${g.skipped} pulada${g.skipped > 1 ? 's' : ''}` : '')}</span>
          <span className="shrink-0 t-meta text-muted-foreground tnum">
            {[g.reviewed ? usd(g.costUsd) + ' · ' + tok(g.tokens) + ' tokens' : null, usoDaRodada(g.usage)].filter(Boolean).join(' · ')}
          </span>
        </li>)}
      </ul> : aberto ? null : <Empty icon={I.Repeat} title={active ? 'Nenhuma rodada terminada ainda' : 'Nenhuma rodada ainda'}>
        {active ? 'O loop grava uma linha por rodada assim que a primeira termina.' : 'O loop revisa de tempos em tempos as PRs do escopo que mudaram de head. Inicie aqui ou com /hades review --loop.'}
      </Empty> : null}
    </CardContent>
  </Card>;
}

function EmCurso({ list, openJob }) {
  return <Card data-tour-step-id="reviews-curso">
    <CardHeader title="Em curso" summary={plural(list.length, 'sessão', 'sessões')} />
    <CardContent>
      <ul className="-mt-2">
        {list.map((r) => <li key={r.id} className="grid gap-2 border-b py-3 last:border-b-0">
          <div className="flex items-baseline gap-3">
            <Mono className="shrink-0 t-label">{'#' + r.pr}</Mono>
            <span className="min-w-0 flex-1 truncate t-body">{r.title || howLine(r)}</span>
            <span className="shrink-0 t-meta text-muted-foreground tnum">{'começou ' + ago(r.started)}</span>
          </div>
          <Fio s={r.fase === 'fila' ? 'parado' : 'fiando'} label={`Revisão de #${r.pr}: ${faseDe(r)} desde ${ago(r.fase ? r.faseDesde || r.started : r.started)}`} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 t-meta text-muted-foreground">
            <span className="shrink-0 font-medium text-foreground" data-tour-step-id="reviews-fase">{faseDe(r)}</span>
            <span className="min-w-0 flex-1">{(r.title ? howLine(r) + ' · ' : '') + (r.post ? 'publica ao terminar' : 'só local')}</span>
            {r.job ? <Button variant="ghost" size="xs" icon={I.SquareTerminal} onClick={() => openJob(r.job)}>Ver a execução</Button> : null}
          </div>
        </li>)}
      </ul>
    </CardContent>
  </Card>;
}

// o resultado de uma revisão em uma linha: veredito com forma e contagens, a falha com o motivo, ou interrompida
function Resultado({ r }) {
  const v = VERDICT[r.verdict];
  const VIcon = v?.[2];
  if (r.state === 'falhou') return <span className="flex min-w-0 items-center gap-2 t-body">
    <Badge variant="bad" icon={I.CircleX}>Falhou</Badge>
    {r.error ? <Tip text={r.error} className="min-w-0">
      <span className="min-w-0 break-words text-muted-foreground md:truncate">{r.error}</span>
    </Tip> : null}
  </span>;
  if (r.state !== 'ok') return <Badge variant="idle" icon={I.CircleSlash}>Interrompida</Badge>;
  const counts = [r.blocking != null ? plural(r.blocking, 'bloqueante', 'bloqueantes') : null, r.important != null ? plural(r.important, 'importante', 'importantes') : null,
    r.inline != null ? `${r.inline} in-line` : null].filter(Boolean);
  return <span className="flex flex-wrap items-center gap-x-2 gap-y-1 t-body">
    {v ? <Badge variant={v[1].slice(5)} icon={VIcon}>{v[0]}</Badge> : <Badge variant="secondary">Concluída, sem veredito</Badge>}
    {counts.length ? <span className="text-muted-foreground tnum">{'· ' + counts.join(' · ')}</span> : null}
  </span>;
}

function Publicacao({ r }) {
  if (r.posted) return <span>comentada no GitHub</span>;
  if (r.post && r.state === 'ok') return <span className="inline-flex flex-wrap items-center gap-2">
    <Badge variant="warn">publicação não confirmada</Badge>
    {r.url ? <a href={r.url} target="_blank" rel="noopener" className="underline underline-offset-2">confira no GitHub</a> : 'confira no GitHub'}
  </span>;
  return <span>{r.post ? 'publicação pedida' : 'só local'}</span>;
}

function LinhaDoHistorico({ r, onReport, openJob, example }) {
  const meta = [<span>{howLine(r)}</span>, <Publicacao r={r} />, r.costUsd != null ? <span>{usd(r.costUsd)}</span> : null,
    r.durationMs ? <span>{dur(r.durationMs / 1000)}</span> : null, r.tokens ? <Tip text={tokTip(r)}>
      <span className="underline decoration-dotted underline-offset-3">{tok(tokTotal(r.tokens)) + ' tokens'}</span>
    </Tip> : null].filter(Boolean);
  return <li data-tour-step-id="reviews-linha" className="grid gap-x-4 gap-y-1.5 border-b py-3 last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto]">
    <div className="grid min-w-0 gap-1">
      <div className="flex min-w-0 items-baseline gap-3">
        <Mono className="shrink-0 t-label">{'#' + r.pr}</Mono>
        {example ? <ExampleSeal /> : null}
        {r.title ? <span className="min-w-0 truncate t-body">{r.title}</span> : null}
        {r.author ? <span className="shrink-0 t-meta text-muted-foreground">{r.author}</span> : null}
        <span className="ml-auto shrink-0 t-meta text-muted-foreground tnum md:hidden">{ago(r.started)}</span>
      </div>
      <Resultado r={r} />
      <div className="flex flex-wrap gap-x-1 t-meta text-muted-foreground tnum">
        {meta.map((m, i) => <React.Fragment key={i}>
          {i ? <span aria-hidden="true">·</span> : null}
          {m}
        </React.Fragment>)}
      </div>
    </div>
    <div className="flex items-center gap-1 max-md:-ml-1.5 md:flex-col md:items-end md:gap-1.5">
      <span className="t-meta text-muted-foreground tnum max-md:hidden">{ago(r.started)}</span>
      <div className="flex flex-wrap items-center gap-0.5">
        {r.report ? <Tip text="Relatório">
          <Button variant="ghost" size="xs" icon={I.FileText} aria-label={`Relatório da revisão de #${r.pr}`} onClick={() => onReport(r)}>
            <span className="md:sr-only">Relatório</span>
          </Button>
        </Tip> : null}
        {r.job ? <Tip text="Execução (log)">
          <Button variant="ghost" size="xs" icon={I.SquareTerminal} aria-label={`Execução da revisão de #${r.pr}`} onClick={() => openJob(r.job)}>
            <span className="md:sr-only">Execução</span>
          </Button>
        </Tip> : null}
        {r.url ? <Tip text="Abrir no GitHub">
          <a href={r.url} target="_blank" rel="noopener" aria-label={`Abrir #${r.pr} no GitHub`} className={ICON_LINK}>
            <I.ExternalLink className="size-4" aria-hidden="true" />
            <span className="md:sr-only">GitHub</span>
          </a>
        </Tip> : null}
      </div>
    </div>
  </li>;
}

function Reviews({ d }) {
  const { toast, confirm, openJob } = useApp();
  // tour da página rodando: o histórico vem do exemplo; os padrões e a lista de PRs seguem reais
  const exemplo = useTourPreview('reviews');
  const [real, setReal] = useState(null);
  const [err, setErr] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [cmd, setCmd] = useState('review-pr');
  const [model, setModel] = useState(null);
  const [effort, setEffort] = useState(null);
  const [postGh, setPostGh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rep, setRep] = useState(null);
  const [visiveis, setVisiveis] = useState([]);
  const [loop, setLoop] = useState(null);
  const [loopErr, setLoopErr] = useState(null);
  const [loopDefaults, setLoopDefaults] = useState(null);
  const x = real && exemplo ? { ...real, items: exemplo.items } : real;
  const loadLoop = useCallback(() => getJSON('/api/reviews/loop').then((l) => {
    // painel antigo ou resposta fora do formato: tratado como erro de leitura, nunca exceção na página
    if (!l || !Array.isArray(l.rounds)) throw new Error(l?.error || 'resposta sem as rodadas');
    setLoop(l); setLoopErr(null);
  }).catch((e) => setLoopErr(e.message || 'falha na leitura')), []);
  useEffect(() => { getJSON('/api/reviews/loop/defaults').then((v) => { if (v && v.everyMin) setLoopDefaults(v); }).catch(() => {}); }, []);
  const load = useCallback(() => {
    loadLoop();
    return getJSON('/api/reviews').then((r) => { setReal(r); setErr(null); }).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [load]);
  useEffect(() => { if (x && model == null) { setModel(x.defaults.model); setEffort(x.defaults.effort); } }, [x, model]);
  if (!x && err) return <Empty icon={I.CircleX} title="Não foi possível ler as revisões">
    <span className="inline-flex flex-wrap items-baseline gap-x-3">
      {err}
      <Button variant="link" size="xs" className="h-auto px-0" onClick={load}>Tentar de novo</Button>
    </span>
  </Empty>;
  if (!x || model == null) return <Loading />;
  const toggle = (n) => setSel((s) => { const t = new Set(s); t.has(n) ? t.delete(n) : t.add(n); return t; });
  const nums = [...sel].sort((a, b) => a - b);
  const running = x.items.filter((r) => r.state === 'rodando');
  const lote = resumoLote(nums.length, x.maxParallel, running.length);
  const past = x.items.filter((r) => r.state !== 'rodando');
  const launch = async () => {
    const list = nums.map((n) => '#' + n).join(' ');
    if (!(await confirm({ title: `Revisar ${list}?`, icon: postGh ? I.Send : I.ScanSearch, confirmLabel: postGh ? 'Revisar e publicar' : 'Revisar',
      description: `${REVIEW_CMD[cmd][0]} · ${cap1(model)} · esforço ${EFFORT[effort] || effort}. Uma sessão claude -p por PR, num worktree descartável (sem build nem teste); acima do teto de revisões ao mesmo tempo, as demais esperam na fila e rodam quando abre vaga.${lote ? ` Agora: ${lote}.` : ''}\n\n`
        + (postGh ? 'Publica um review por PR, só comentário (nunca aprova nem pede mudanças), in-line e com resumo.' : 'Não publica: o relatório fica só aqui.') }))) return;
    setBusy(true);
    let ok = 0;
    for (const n of nums) {
      try { await post('/api/action', { action: 'review', cmd, model, effort, post: postGh, pr: n }); ok++; }
      catch (e) { toast({ kind: 'bad', title: `#${n}: não foi possível iniciar`, desc: e.message }); }
    }
    setBusy(false);
    if (ok) { toast({ kind: 'busy', title: `${ok} revis${ok > 1 ? 'ões iniciadas' : 'ão iniciada'}`, desc: `${lote ? lote + '. ' : ''}Acompanhe em Em curso.` }); setSel(new Set()); setTimeout(load, 800); }
  };
  const done = x.items.filter((r) => r.state === 'ok');
  const failed = x.items.filter((r) => r.state === 'falhou').length;
  const cost = done.reduce((a, r) => a + (r.costUsd || 0), 0);
  const tokAll = done.reduce((a, r) => a + (tokTotal(r.tokens) || 0), 0);
  const posted = x.items.filter((r) => r.posted).length;
  return <div className="grid gap-6">
    <LinhaDeEstado main={running.length ? `${plural(running.length, 'revisão rodando', 'revisões rodando')}: ${running.map((r) => '#' + r.pr).join(' ')}` : 'nenhuma revisão rodando'}
      rest={[`${x.items.length} no histórico, ${plural(done.length, 'concluída', 'concluídas')}${failed ? `, ${failed} com falha` : ''}`,
        plural(posted, 'comentada no GitHub', 'comentadas no GitHub'), done.length ? `${usd(cost)} · ${tok(tokAll)} tokens nas últimas 20 concluídas (equivalente em API)` : null]} />
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Card data-tour-step-id="reviews-prs">
        <CardHeader title="PRs" summary={sel.size ? plural(sel.size, 'selecionada', 'selecionadas') : undefined}
          action={<span className="inline-flex gap-3">
            <Button variant="ghost" size="xs" disabled={!visiveis.length || exemplo} onClick={() => setSel((s) => new Set([...s, ...visiveis]))}>Marcar todas</Button>
            <Button variant="ghost" size="xs" disabled={!sel.size} onClick={() => setSel(new Set())}>Limpar</Button>
          </span>} />
        <CardContent>
          <PrPicker sel={sel} toggle={toggle} applied={new Set()} inSet={new Set()} onItems={(items) => setVisiveis(items.map((i) => i.number))} />
        </CardContent>
      </Card>
      <ComoRevisar cmd={cmd} setCmd={setCmd} model={model} setModel={setModel} effort={effort} setEffort={setEffort}
        postGh={postGh} setPostGh={setPostGh} nums={nums} busy={busy} launch={launch} example={!!exemplo} maxParallel={x.maxParallel} rodando={running.length} />
    </div>
    {running.length ? <EmCurso list={running} openJob={openJob} /> : null}
    <LoopDeRevisao loop={loop} loopErr={loopErr} reload={loadLoop} defaults={loopDefaults} example={!!exemplo}
      job={(d?.jobs || []).find((j) => j.action === 'review-loop' && j.state === 'rodando')} />
    <Card data-tour-step-id="reviews-historico">
      <CardHeader title="Histórico" summary={past.length ? '20 mais recentes' : undefined} />
      <CardContent>
        {past.length ? <ul className="-mt-2">
          {past.map((r) => <LinhaDoHistorico key={r.id} r={r} onReport={setRep} openJob={openJob} example={!!exemplo} />)}
        </ul> : <Empty icon={I.ScanSearch} title="Nenhuma revisão terminada ainda">
          Marque PRs e clique em Revisar.
        </Empty>}
      </CardContent>
    </Card>
    <ReviewReport open={!!rep} onClose={() => setRep(null)} r={rep} />
  </div>;
}

HadesCore.registerPage('reviews', Reviews);
})();
