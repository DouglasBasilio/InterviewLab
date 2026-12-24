// Local checks only. Nothing in the corrections below is appended to the model prompt.
const topics = {
  signals: /\bsignals?\b/i,
  guards: /\b(?:guards?|canactivate(?:child)?|canmatch|canload|candeactivate)\b/i,
  lazy: /\b(?:lazy[ -]?load\w*|loadchildren|loadcomponent)\b/i,
  router: /\b(?:routermodule|router module|angular router|angular routing)\b/i,
};
const angular = /\b(?:angular|router\s*module|route guards?|canmatch|canload|loadchildren|loadcomponent)\b/i;
const otherDomain = /\b(?:unix|linux|posix|signals? processing|ef core|entity framework|hibernate|django|react router|vue)\b/i;
const releases = /\bangular\s*,?\s*(?:v(?:ersion)?\s*)?(?:1[4-9]|2\d|sixteen|seventeen)\b/i;
const related = /\b(?:relate|together|interact|combine|compare|difference|versus|vs|relationship)\b/i;

export function standaloneQuestion(q) {
  if (/^(?:how do async and await|can you give me an example of a mistake|pode me dar um exemplo de um erro)\b/i.test(q)) return true;
  return !related.test(q) && !/\b(?:that|it|those|these|them|this|another|previous)\b/i.test(q)
    && (angular.test(q) || topics.signals.test(q) || topics.lazy.test(q));
}

export function topicError(question, answer) {
  const q = String(question || '').normalize('NFKC');
  const s = String(answer || '').normalize('NFKC').replace(/[\u0060*]/g, '');
  if (otherDomain.test(q) || ![angular, ...Object.values(topics)].some(re => re.test(q))) return null;
  const asked = Object.keys(topics).filter(k => topics[k].test(q));
  if (asked.length && !releases.test(q)) {
    const extra = ['signals', 'guards', 'lazy'].some(k => !asked.includes(k) && topics[k].test(s));
    if (extra && !(asked.length === 1 && asked[0] === 'router' && /\b(?:features|capabilities|what can you do|performance|security)\b/i.test(q))) return 'topic_drift';
  }
  if (/\bcanload\b/i.test(s) && !/\b(?:deprecat\w*|obsolete|legacy|avoid|replaced|no longer recommended)\b/i.test(s)) return 'deprecated_guard';
  if (topics.guards.test(q) && /\bguards?(?:\s+in\s+angular)?\s+(?:are|must be)\s+(?:always\s+|implemented as\s+)?(?:services|classes)\b/i.test(s)) return 'guard_type';
  const aotOrNegatedCompile = /\b(?:build[- ]time|at build|aot|ahead[- ]of[- ]time|pre-?compil\w*|not|never|doesn['’]t|don['’]t|without)\b/i.test(s);
  if (topics.lazy.test(q) && (
    /\b(?:router splits|(?:fetches|downloads|loads).{0,80}compiles? (?:it|the)|compil\w* (?:at runtime|on navigation))\b/i.test(s)
    || (!aotOrNegatedCompile && /\b(?:angular|router|browser|framework|and|then|to|will|can)\b.{0,25}\bcompiles?\s+(?:it|them|the\s+(?:module|bundle|chunk|code|component))\b/i.test(s))
  )) return 'lazy_build';
  if (topics.signals.test(q) && (/\b(?:change detection (?:runs|checks) only|only (?:re-?)?renders? (?:the )?parts)\b/i.test(s)
      || (/\b(?:require(?:s|d)?|need(?:s)?|have to|must)\b.{0,35}\bmanage subscriptions?\b|\bmanual(?:ly)?\s+subscrib/i.test(s) && !/\b(?:not|no|without|don't|doesn't|avoid|unlike)\b/i.test(s)))) return 'signals_detection';
  const backend = /\b(?:back[- ]?end|web\s*\/?\s*api|apis?|windows services?|background services?)\b/i;
  if ((topics.router.test(q) || /\b(?:angular router|router configuration|routermodule)\b/i.test(s))
      && backend.test(s) && /\b(?:shar\w+|reus\w+|import\w*|configure\w*|run\w*)\b/i.test(s)
      && !/\b(?:not|never|cannot|can't|separate|doesn't|don't)\b/i.test(s)) return 'frontend_boundary';
  const intro = /\b(?:introduc\w+|added|brought|debut\w*|first appeared|new in|launched|first shipped|came with)\b/i;
  if (intro.test(s) && !/\b(?:not|already|before|earlier|since|didn't|wasn't)\b/i.test(s)) {
    for (const part of s.split(/(?:[.;]|\bwhile\b|,\s*(?=Angular))/i)) {
      const v = Number((part.match(/(?:angular\s*(?:version\s*)?v?|v)(1[4-9]|2\d)\b/i)
        || q.match(/angular\s*v?(1[4-9]|2\d)\b/i))?.[1]);
      if (!v) continue;
      if ((v >= 16 && /\b(?:standalone (?:components?|api|support)|strict(?: mode|templates| template)|inject(?:\(\)| function))\b/i.test(part))
          || (v !== 17 && /@(?:if|for|defer)\b|built-in control flow|deferrable views/i.test(part))
          || (v !== 16 && /\bsignals?\b/i.test(part) && !/\b(?:stable|stabili\w+|inputs?|queries|model|linked)\b/i.test(part))) return 'angular_release';
    }
  }
  return null;
}

export function correction(reason, question, language = 'en') {
  const pt = language === 'pt';
  switch (reason) {
    case 'angular_release':
      if (/\bangular\s*16(?:\+|\s+plus|\s+and\s+17)/i.test(question))
        return pt
          ? 'O Angular 16 introduziu signals em developer preview. O Angular 17 adicionou control flow nativo, como @if e @for. Eu verificaria a versão alvo antes de alterar templates existentes.'
          : 'Angular 16 introduced signals in developer preview. Angular 17 added built-in control flow, like @if and @for. I would check the target version before changing existing templates.';
      return null;
    case 'guard_type':
    case 'deprecated_guard':
      return pt
        ? 'Route guards no Angular controlam a navegação, geralmente como funções como CanActivate ou CanDeactivate. Por exemplo, CanDeactivate pode avisar sobre alterações não salvas. A API ainda precisa aplicar as permissões.'
        : 'Angular route guards control navigation. For example, CanDeactivate can warn about unsaved edits. The API still needs to enforce permissions.';
    case 'lazy_build':
      return pt
        ? 'O lazy loading adia o download de código compilado até que a rota seja acessada. Por exemplo, loadComponent carrega uma página sob demanda. Isso reduz o bundle inicial, mas a primeira visita pode levar um pouco mais.'
        : 'Lazy loading defers downloading code until it is needed. For example, loadComponent can load a reports page on demand. This reduces the initial bundle, but the first visit may take longer.';
    case 'signals_detection':
      return pt
        ? 'O Angular acompanha automaticamente quais componentes leem um signal, sem precisar gerenciar assinaturas manualmente. Por exemplo, um computed signal pode contar itens pendentes a partir de uma única fonte de estado.'
        : 'Angular tracks which components read a signal. For example, a computed signal can count pending items. I would keep the source list in one place to avoid duplicate state.';
    default: return null;
  }
}

export function interviewBoundary(params, text, evidence, guard) {
  const q = params.question;
  const pt = params.language === 'pt';
  const reply = (en, br) => ({ guarded: true, reasons: ['experience_boundary'], text: pt ? br : en });
  const lines = evidence.split(/\n|[.!?] +/);
  if (/clean architecture/i.test(q) && /example|exemplo/i.test(q) && !/clean architecture/i.test(evidence)) {
    return reply(
      'In Clean Architecture, dependencies point toward the business rules. For example, I would put order validation in the domain and define a repository interface in the application layer. Infrastructure would implement it with EF Core, so I could test the use case without a database.',
      'Na Clean Architecture, as dependências apontam para as regras de negócio. Por exemplo, eu colocaria a validação de pedidos no domínio e a interface do repositório na aplicação. A infraestrutura implementaria essa interface com EF Core. Assim eu poderia testar o caso de uso sem banco de dados.');
  }
  if (guard?.source === 'needs-source' && /sftp/i.test(q) && /soap/i.test(q) && /xml/i.test(q)) {
    return reply(
      'I would need to confirm my direct production experience with each of those tools. For SFTP, I would check the host key and transfer logs. For SOAP, I would review the WSDL and validate the XML against its schema.',
      'Preciso confirmar a experiência em produção com cada uma dessas tecnologias. No SFTP, eu verificaria a chave do servidor e os registros de transferência. Para SOAP, revisaria o WSDL e validaria o XML contra o esquema.');
  }
  if (/legacy|legad|\.net|moderniz/i.test(q) && /(?:\b(?:I|we) (?:once |recently )?(?:migrated|upgraded|modernized)|\b(?:migrei|migramos|modernizei)\b)/i.test(text)
      && !lines.some(l => /migrat|migraç|migrei|upgrade|moderniz/i.test(l) &&
        (text.match(/banking|bancário|\.net (?:framework )?\d+(?:\.\d+)?/gi) || []).every(t => l.toLowerCase().includes(t.toLowerCase())))) {
    const maintained = lines.some(l => /(?:maintained|supported|worked on|mantive|dei suporte|trabalhei com).{0,75}\.net framework/i.test(l));
    if (maintained) return reply(
      'I have worked on existing .NET Framework applications. When changing legacy code, I would first test the current behavior, then make small changes and check for regressions.',
      'Já trabalhei com aplicações existentes em .NET Framework. Antes de alterar o código legado, eu testaria o comportamento atual. Depois faria pequenas mudanças e verificaria possíveis regressões.');
    return reply(
      'For a legacy .NET application, I would first identify the business rules and add tests around the existing behavior. Then I would upgrade one component at a time and check for regressions before each release.',
      'Em uma aplicação .NET legada, eu identificaria as regras de negócio e criaria testes para o comportamento atual. Depois, atualizaria um componente por vez e verificaria possíveis regressões antes de cada entrega.');
  }
  const mistake = /\b(?:mistake|erro que|erro seu)\b/i.test(q);
  const incident = /\b(?:outage|production (?:issue|incident)|incidente|problema crítico)\b/i.test(q);
  if ((mistake || incident) && /\b(?:tell me|example|you (?:made|had|handled|resolved)|conte|exemplo|voce|você)\b/i.test(q) && (guard?.source === 'needs-story' ||
      !lines.some(l => (mistake ? /mistake|my error|meu erro|errei/i : /outage|production (?:issue|incident)|incidente/i).test(l)
        && (text.match(/payment|pagamento|batch|lote|null|\.net 4\.8/gi) || []).every(t => l.toLowerCase().includes(t.toLowerCase()))))) {
    return mistake ? reply(
      'I need a moment to think of a specific example. If I missed an edge case, I would take responsibility, reproduce it with a failing test and share the fix with the team.',
      'Preciso de um momento para lembrar de um exemplo concreto. Se eu deixasse passar um caso de borda, assumiria o erro, reproduziria a falha com um teste e compartilharia a correção com a equipe.')
      : reply(
      'I would first check who was affected and whether a recent deployment caused the issue. I would prioritize restoring service, keep the team informed and add a regression test after finding the cause.',
      'Primeiro eu verificaria quem foi afetado e se o problema começou após uma implantação. Minha prioridade seria restabelecer o serviço e manter a equipe informada. Depois de encontrar a causa, eu adicionaria um teste de regressão.');
  }
}
