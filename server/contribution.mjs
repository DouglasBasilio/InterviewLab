const norm = s => s.normalize('NFKC').replace(/[’]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
const fold = s => norm(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const peerActor = /\b(?:colleagues?|other developers?|teammates?|peers?|my team|team lead|colegas?|outros desenvolvedores|l[ií]der(?:es)? t[eé]cnic\w*)\b/i;
const accompaniment = /\b(?:with|alongside|com)\s+(?:my |the |a |minha |o |meu )?(?:colleagues?|teammates?|peers?|team|colegas?|equipe|time)\b/i;
const peerAction = /\b(?:led|owned|handled|ran|drove|executed|managed|conducted|did|performed|upgraded|migrated|modernized|lideraram|liderou|conduziram|conduziu|executaram|executou|fizeram|fez|assumiram|assumiu|atualizaram|migraram|modernizaram)\b/i;
const migrationTerm = /\b(?:upgrad\w*|migrat\w*|migra(?:r|nd\w*|[çc][aãõo]\w*)|migr(?:ei|ou|am\w*)|moderniz\w*|moderniza[çc][aãõo]\w*|atualiz\w*|atualiza[çc][aãõo]\w*)\b/i;
const participationCue = /\b(?:work(?:ed|ing)?|help(?:ed|ing)?|support(?:ed|ing)?|participat(?:ed|ing|ion)|collaborat(?:ed|ing|ion)|contribut(?:ed|ing|ion)|maintain(?:ed|ing|enance)|test(?:ed|ing)?|assist(?:ed|ing)?|during|while|trabalh(?:ei|ando|o)|ajud(?:ei|ando)|apoi(?:ei|ando)|particip(?:ei|ando|a[çc][aã]o)|colabor(?:ei|ando)|contribu(?:[ií]|indo)|mant(?:ive|endo|en[çc][aã]o|er)|test(?:ei|ando)|durante|enquanto)\b/i;
const factNegation = /\b(?:not|never|cannot|can't|won't|wouldn't|would|could|if|example only|no (?:confirmed|hands-on|direct|verified|prior|production)|n[aã]o|nunca|poderia|sem experi[êe]ncia)\b/i;
const clauseNegationOrHypothetical = /\b(?:not|never|no|without|neither|nor|don['’]t|doesn['’]t|didn['’]t|haven['’]t|hasn['’]t|hadn['’]t|won['’]t|wouldn['’]t|couldn['’]t|can['’]t|cannot|would|could|should|might|may|if|want to|like to|hope to|plan to|open to|eager to|looking to|n[aã]o|nunca|jamais|sem|nem|poderia|gostaria|quero|espero|pretendo|aberto a|aberta a|se eu)\b/i;
const clauseSplit = /[,;:.!?]|\b(?:but|however|though|although|while|yet|mas|por[eé]m|contudo|entretanto|enquanto)\b/i;
const currentWorkCue = /(?:current|atual|i work|worked on|trabalho|trabalhei|maintaining|mantenho)/i;
const ptSentenceCue = /\b(?:eu|minha|meu|nossa|nosso|tenho|fui|migra[çc][aã]o|atualiza[çc][aã]o|liderando|migrando|atualizando|conduzindo|modernizando)\b/i;

const DIRECT_PATTERNS = [
  /\b(?:i|we)(?:['’]ve| have| had)?\s+(?:(?:first|initially|personally|also|directly|successfully|independently|solely)\s+)?(led|owned|designed|spearheaded|headed|architected|upgraded|migrated|modernized)\b/gi,
  /\b(?:(?:i|we)\s+(?:was|were|am|are|have been|had been)\s+(?:the\s+)?(?:(?:technical|tech|main|primary|sole)\s+)?(lead|leader|architect|owner|in charge|responsible)|as\s+(?:the\s+)?(?:(?:technical|tech|main|primary)\s+)?(lead|leader|architect|owner))\s+(?:of|for|on|behind)(?=\s+(?:(?:leading|upgrading|migrating|modernizing|owning|designing|architecting)\b|(?:the\s+|our\s+|this\s+)?(?:[\w.+#-]+\s+){0,3}(?:upgrad\w*|migrat\w*|moderniz\w*|architect\w*|rollout\w*|transition\w*)\b))/gi,
  /\b(?:(?:eu|n[oó]s)\s+)?(?:(?:j[aá]|tamb[eé]m|pessoalmente|diretamente|sozinho|sozinha)\s+)?(liderei|lideramos|projetei|projetamos|desenhei|desenhamos|arquitetei|arquitetamos|assumi(?:mos)? a responsabilidade (?:por|pela|pelo)|migrei|migramos|atualizei|atualizamos|modernizei|modernizamos)\b/gi,
  /\b(?:(?:eu|n[oó]s)\s+)?(?:(?:j[aá]|tamb[eé]m|pessoalmente|diretamente)\s+)?(conduzi(?:mos)?)(?=\s+(?:a\s+|o\s+|as\s+|os\s+)?(?:migra\w*|atualiza\w*|moderniza\w*|arquitetura|projeto|equipe|time|transi\w*|mudan\w*)\b)/gi,
  /\b(?:(?:eu\s+)?(?:fui|era|sou|fiquei)|como)\s+(?:o\s+|a\s+)?(?:(?:principal|t[eé]cnic[oa])\s+)?(l[ií]der|arquiteto|arquiteta|dono|dona|respons[aá]vel)\s+(?:por|pela|pelo|pelas|pelos|da|do|das|dos|na|no)(?=\s+(?:(?:liderar|conduzir|migrar|atualizar|modernizar|projetar|arquitetar)\b|(?:a\s+|o\s+)?(?:[\w.+#-]+\s+){0,3}(?:migra\w*|atualiza\w*|moderniza\w*|arquitetura|rearquitetura|transi[çc][aã]o)\b))/gi,
];

const COORDINATED_DIRECT_EN = /\b(?:and|then|also)\s+(?:personally\s+|directly\s+)?(led|owned|designed|spearheaded|headed|architected|upgraded|migrated|modernized)\b/gi;

const INDIRECT_PATTERNS = [
  /\b(?:my|our)\s+(?:(?:hands[- ]on|direct|practical|prior|previous|past|extensive|strong|deep|recent|proven)\s+)?(?:experience|background|work|role|history|track record|focus|efforts?)\s+(?:(?:in|of|with)\s+)?(upgrading|migrating|modernizing|leading|owning|designing|architecting|spearheading|heading|driving)\b/gi,
  /\b(?:my|our)\s+(?:(?:direct|technical)\s+)?(leadership|ownership)\s+(?:of|in|on|over)\b/gi,
  /\b(?:my|our)\s+(upgrade|migration|modernization)\s+(?:of|to|from)\b/gi,
  /\b(?:i|we)\s+(?:have|had|['’]ve had|gained|bring|brought|built|developed)\s+(?:(?:hands[- ]on|direct|practical|extensive|strong|deep|prior|previous|real[- ]world|solid|proven)\s+)?experience\s+(?:(?:in|with)\s+)?(upgrading|migrating|modernizing|leading|owning|designing|architecting|spearheading|heading|driving)\b/gi,
  /\b(?:minha|nossa|meu|nosso)\s+(?:(?:ampla|forte|s[oó]lida|vasta|extensa|recente|direta|pr[aá]tica)\s+)?(?:experi[êe]ncia|viv[êe]ncia|atua[çc][aã]o|trajet[oó]ria|bagagem|trabalho|hist[oó]rico)\s+(?:(?:pr[aá]tica|direta)\s+)?(?:(?:em|ao)\s+)?(atualizando|migrando|modernizando|liderando|conduzindo|projetando|desenhando|arquitetando|comandando|atualizar|migrar|modernizar|liderar|conduzir|projetar|arquitetar)\b/gi,
  /\b(?:minha|nossa)\s+(?:(?:experi[êe]ncia|atua[çc][aã]o)\s+(?:na|no)\s+)?(lideran[çc]a|condu[çc][aã]o|arquitetura)\s+(?:da|do|das|dos|na|no|de)(?=\s+(?:[\w.+#-]+\s+){0,3}(?:migra\w*|atualiza\w*|moderniza\w*|sistema|plataforma|projeto|servi[çc]o)\b)/gi,
  /\b(?:(?:eu|n[oó]s)\s+)?(?:tenho|temos|tive|tivemos|adquiri|adquirimos|ganhei|ganhamos|acumulei|trago)\s+(?:(?:ampla|forte|s[oó]lida|vasta|direta|pr[aá]tica)\s+)?experi[êe]ncia\s+(?:(?:pr[aá]tica|direta)\s+)?(?:(?:em|ao)\s+)?(atualizando|migrando|modernizando|liderando|conduzindo|projetando|desenhando|arquitetando|comandando|atualizar|migrar|modernizar|liderar|conduzir|projetar|arquitetar)\b/gi,
];

const FIRST_PERSON_CLAUSE_INDIRECT_EN = /(?:^|,\s*)(?:having\s+(led|owned|designed|spearheaded|headed|architected|upgraded|migrated|modernized)|(?:hands[- ]on\s+|direct\s+)?experience\s+(?:in\s+)?(upgrading|migrating|modernizing|leading|owning|designing|architecting|spearheading|heading|driving))\b/gi;
const FIRST_PERSON_CLAUSE_INDIRECT_PT = /(?:^|,\s*)ao\s+(liderar|conduzir|migrar|atualizar|modernizar|projetar|arquitetar)\b/gi;
const NOMINAL_MIGRATION_INDIRECT = /\b(?:(?:my|our)\s+(?:(?:hands[- ]on|direct|practical)\s+)?experience\s+(?:in|with)\s+(?=(?:the\s+)?(?:[\w.+#-]+\s+){0,3}(?:upgrade|migration)\b)|(?:minha|nossa)\s+(?:(?:pr[aá]tica|direta)\s+)?experi[êe]ncia\s+(?:na|em|com a?)\s+(?=(?:[\w.+#-]+\s+){0,3}(?:migra[çc][aã]o|atualiza[çc][aã]o)\b))/gi;

const FAMILY_FACT_RE = {
  lead: /\b(?:(?:i|we)(?:['’]ve| have| had)?\s+(?:\w+\s+)?(?:led|spearheaded|headed|drove)|(?:eu |n[oó]s )?(?:liderei|lideramos|conduzi|conduzimos))\b/i,
  own: /\b(?:(?:i|we)(?:['’]ve| have| had)?\s+(?:\w+\s+)?owned|(?:eu |n[oó]s )?assumi(?:mos)? a responsabilidade)\b/i,
  design: /\b(?:(?:i|we)(?:['’]ve| have| had)?\s+(?:\w+\s+)?(?:designed|architected)|(?:eu |n[oó]s )?(?:projetei|projetamos|desenhei|desenhamos|arquitetei|arquitetamos))\b/i,
  upgrade: /\b(?:(?:i|we)(?:['’]ve| have| had)?\s+(?:\w+\s+)?(?:upgraded|migrated|modernized)|(?:eu |n[oó]s )?(?:atualizei|atualizamos|migrei|migramos|modernizei|modernizamos))\b/i,
};
const FIRST_PERSON_FACT_SUBJECT = /\b(?:i|we|eu|n[oó]s)\b/i;
const COORDINATED_FAMILY_VERB_RE = {
  lead: /(?:,\s*|\b(?:and|then|also|e)\s+)(?:led|spearheaded|headed|drove|liderei|lideramos|conduzi|conduzimos)\b/i,
  own: /(?:,\s*|\b(?:and|then|also|e)\s+)(?:owned|assumi(?:mos)? a responsabilidade)\b/i,
  design: /(?:,\s*|\b(?:and|then|also|e)\s+)(?:designed|architected|projetei|projetamos|desenhei|desenhamos|arquitetei|arquitetamos)\b/i,
  upgrade: /(?:,\s*|\b(?:and|then|also|e)\s+)(?:upgraded|migrated|modernized|atualizei|atualizamos|migrei|migramos|modernizei|modernizamos)\b/i,
};

const PREDICATE_CUT = /\s+(?:shows?|helps?|helped|taught|gave|gives?|prepared?|prepares?|allows?|allowed|enables?|enabled|makes?|made|demonstrates?|demonstrated|proves?|proved|means?|meant|fits?|aligns?|ensured?|improved?|reduced?|was|were|is|are|mostra\w*|ajuda\w*|ajudou|ensin\w*|deu|prepara\w*|permit\w*|demonstra\w*|prova\w*|melhor\w*|reduz\w*|garanti\w*|trouxe|foi|eram|me\s+(?:prepara\w*|ajuda\w*|ensin\w*|deu|trouxe)|se\s+alinha)\b|[,;:.!?]/i;

const TARGET_STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'from', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'into', 'onto', 'over', 'as',
  'and', 'or', 'my', 'our', 'this', 'that', 'these', 'those', 'it', 'its', 'new', 'newer', 'latest', 'legacy',
  'system', 'systems', 'app', 'application', 'applications', 'platform', 'service', 'services', 'stack', 'codebase',
  'upgrade', 'upgrades', 'upgrading', 'migration', 'migrations', 'migrating', 'modernization', 'modernizing', 'rollout',
  'o', 'a', 'os', 'as', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas', 'para', 'por',
  'pelo', 'pela', 'com', 'e', 'ou', 'meu', 'minha', 'nosso', 'nossa', 'esse', 'essa', 'este', 'esta', 'versao', 'versoes',
  'sistema', 'sistemas', 'aplicacao', 'aplicacoes', 'plataforma', 'servico', 'servicos', 'legado', 'legados', 'legadas',
  'migracao', 'migracoes', 'atualizacao', 'atualizacoes', 'modernizacao', 'transicao', 'projeto', 'projetos',
]);

const PEER_META_STOPWORDS = new Set([
  'colleagues', 'colleague', 'other', 'developers', 'developer', 'teammates', 'teammate', 'peers', 'peer',
  'team', 'lead', 'colegas', 'colega', 'outros', 'desenvolvedores', 'led', 'owned', 'handled', 'ran',
  'drove', 'executed', 'managed', 'conducted', 'did', 'performed', 'lideraram', 'liderou', 'conduziram',
  'conduziu', 'executaram', 'executou', 'fizeram', 'fez', 'assumiram', 'assumiu', 'atualizaram', 'migraram',
]);

function hasPeerActor(fact) {
  return peerActor.test(fact) && !accompaniment.test(fact);
}

function claimFamily(verb) {
  const v = fold(verb || '');
  if (/^(?:led|leading|lead|leader|leadership|spearhead\w*|head(?:ed|ing)|drove|driving|in charge|responsible|responsavel|lider\w*|conduz\w*|conducao|comand\w*)/.test(v)) return 'lead';
  if (/^(?:own\w*|assumi|dono|dona)/.test(v)) return 'own';
  if (/^(?:design\w*|architect\w*|projet\w*|desenh\w*|arquitet\w*)/.test(v)) return 'design';
  return 'upgrade';
}

function significantTokens(text) {
  return [...new Set(
    (fold(text).match(/\.?[a-z0-9]+(?:[-.][a-z0-9]+)*[+#]*/g) || [])
      .filter(t => (t.length > 1 || /^\d+$/.test(t)) && !TARGET_STOPWORDS.has(t))
  )];
}

function hasToken(foldedFact, token) {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, 'i').test(foldedFact);
}

function extractTargetPhrase(sentence, endIndex) {
  const tail = sentence.slice(endIndex).trim();
  if (!tail) return '';
  const cut = tail.search(PREDICATE_CUT);
  return (cut === -1 ? tail : tail.slice(0, cut)).trim();
}

function findActiveClaims(sentence) {
  const candidates = [];
  const collect = (regex, kind) => {
    for (const m of sentence.matchAll(regex)) {
      const verb = m.slice(1).find(Boolean) || m[0];
      candidates.push({
        index: m.index,
        end: m.index + m[0].length,
        match: m[0],
        kind,
        family: claimFamily(verb),
      });
    }
  };
  for (const re of DIRECT_PATTERNS) collect(re, 'direct');
  if (/\b(?:i|we)\b/i.test(sentence)) collect(COORDINATED_DIRECT_EN, 'direct');
  for (const re of INDIRECT_PATTERNS) collect(re, 'indirect');
  if (/\b(?:i|me|my|we|us|our)\b/i.test(sentence)) collect(FIRST_PERSON_CLAUSE_INDIRECT_EN, 'indirect');
  if (/\b(?:eu|me|meu|minha|meus|minhas|n[oó]s|nosso|nossa|mantive|aprendi|garanti|priorizei|coordenei|percebi|vi|sei|posso)\b/i.test(sentence)) {
    collect(FIRST_PERSON_CLAUSE_INDIRECT_PT, 'indirect');
  }
  if (!participationCue.test(sentence)) collect(NOMINAL_MIGRATION_INDIRECT, 'indirect');

  candidates.sort((a, b) => a.index - b.index || (b.end - a.end));
  const active = [];
  for (const c of candidates) {
    if (active.some(prev => c.index >= prev.index && c.index < prev.end)) continue;
    const prefix = (sentence.slice(0, c.index).split(clauseSplit).pop() || '').trim();
    if (prefix && clauseNegationOrHypothetical.test(prefix)) continue;
    active.push(c);
  }
  return active;
}

function isClaimSupported(claim, sentence, targetPhrase, isMigration, facts) {
  const part = norm(sentence.slice(claim.index)).replace(/[.!?]+$/, '');
  const exactDirect = claim.kind === 'direct' && facts.some(f =>
    !hasPeerActor(f) && (' ' + f + ' ').includes(' ' + part) &&
    !/[a-z0-9]/i.test(f.charAt(f.indexOf(part) + part.length))
  );
  if (exactDirect) return true;

  const tokens = significantTokens(targetPhrase);
  const familyRe = FAMILY_FACT_RE[claim.family];
  const coordRe = COORDINATED_FAMILY_VERB_RE[claim.family];
  return facts.some(f => {
    if (hasPeerActor(f)) return false;
    const coordinatedOwnAction = Boolean(coordRe && FIRST_PERSON_FACT_SUBJECT.test(f) && coordRe.test(f));
    const matchesAction = familyRe.test(f) || coordinatedOwnAction ||
      (claim.family === 'upgrade' && isMigration && (FAMILY_FACT_RE.lead.test(f) || (FIRST_PERSON_FACT_SUBJECT.test(f) && COORDINATED_FAMILY_VERB_RE.lead.test(f))) && migrationTerm.test(f));
    if (!matchesAction) return false;
    const folded = fold(f);
    if (tokens.length === 0) return !isMigration || migrationTerm.test(f);
    return tokens.every(t => hasToken(folded, t));
  });
}

function hasPeerMigrationConflict(targetPhrase, isMigration, peerMigrationFacts) {
  if (!isMigration || peerMigrationFacts.length === 0) return false;
  const tokens = significantTokens(targetPhrase);
  if (tokens.length === 0) return true;
  return peerMigrationFacts.some(f => {
    const folded = fold(f);
    if (tokens.some(t => hasToken(folded, t))) return true;
    const factTargets = significantTokens(f).filter(t => !PEER_META_STOPWORDS.has(t));
    return factTargets.length === 0;
  });
}

// Evidence must be affirmative, first-person and about the same action.
// The generated draft, vacancy and previous suggestions are never evidence.
export function qualifyContribution(text, params = {}) {
  const source = [params.resume, params.playbook].filter(Boolean).join('\n');
  const facts = source.split(/\n|(?<=[.!?])\s+/).map(norm).filter(s => s && !factNegation.test(s));
  const peerMigrationFacts = facts.filter(f => hasPeerActor(f) && peerAction.test(f) && migrationTerm.test(f));
  const hasCurrentWork = currentWorkCue.test(source);
  let changed = false;
  const seenFallback = new Set();

  const sentences = text.split(/(?<=[.!?])\s+/).map(sentence => {
    const claims = findActiveClaims(sentence);
    if (claims.length === 0) return sentence;

    const isMigration = migrationTerm.test(sentence);
    let failing = null;
    for (const claim of claims) {
      const targetPhrase = extractTargetPhrase(sentence, claim.end);
      const supported = isClaimSupported(claim, sentence, targetPhrase, isMigration, facts);
      const peerConflict = hasPeerMigrationConflict(targetPhrase, isMigration, peerMigrationFacts);
      if (!supported || peerConflict) {
        failing = { claim, targetPhrase, peerConflict };
        break;
      }
    }
    if (!failing) return sentence;

    changed = true;
    const pt = params.language === 'pt' || (!params.language && ptSentenceCue.test(sentence));

    if (failing.peerConflict && hasCurrentWork) {
      const reply = pt
        ? 'Meus colegas lideraram as atualizações. Eu trabalhei na aplicação com a equipe.'
        : 'My colleagues led the upgrades. I worked on the application with the team.';
      if (seenFallback.has(reply)) return '';
      seenFallback.add(reply);
      return reply;
    }

    const object = norm(failing.targetPhrase).split(/\s+(?:and|or|with|for|e|ou|com|para)\s+|[,;]/)[0].trim();
    if (object.length > 3 && !isMigration && facts.some(f =>
      !hasPeerActor(f) &&
      /\b(?:i (?:worked on|contributed to|implemented|built)|trabalhei(?: em| no| na)?|contribu[ií]|implementei)\b/.test(f) &&
      f.includes(object)
    )) {
      const original = failing.targetPhrase.slice(0, object.length).trim();
      return (pt ? 'Trabalhei em ' : 'I worked on ') + original + '.';
    }

    const reply = pt
      ? 'Posso explicar como eu abordaria esse trabalho, sem assumir a autoria da solução.'
      : 'I can walk you through how I would approach that work.';
    if (seenFallback.has(reply)) return '';
    seenFallback.add(reply);
    return reply;
  }).filter(Boolean).join(' ');

  return { changed, text: changed ? sentences : text };
}
