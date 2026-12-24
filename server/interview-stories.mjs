import { qualifyContribution } from './contribution.mjs';
import { sanitizeUntrustedText } from './untrusted-input.mjs';

const fold = s => s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
export function storyTopic(question) {
  const q = fold(question);
  if (/\b(?:any (?:other |more )?questions (?:from|for)|questions (?:for me|for us)|alguma (?:outra )?pergunta|perguntas para (?:mim|nos)|alguma duvida)\b/.test(q)) return 'closing';
  if (/\b(?:personal projects?|side projects?|projetos? pessoais|projeto pessoal|projetos? paralelos?)\b/.test(q)) return 'personal_projects';
  if (/\b(?:ai (?:coding )?(?:tools?|assistants?|agents?)|ferramentas de ia|assistentes de ia)\b/.test(q) &&
      /\b(?:you|your|using|use|usa|utiliza|voce)\b/.test(q)) return 'ai_tools';
  if (/\b(?:how would|how do i|how can i|what is|what are the|imagine|suppose|como voce faria|como resolveria)\b/.test(q)) return null;
  if (/stored procedure|procedimento armazenado/.test(q) && /slow|lent[ao]|time was going|had to fix|you fixed/.test(q)) return 'slow_procedure';
  if (/bug|defect|defeito/.test(q) && /tricky|layers|front.end|back.end|camadas|database/.test(q)) return 'cross_layer_defect';
  if (/first (?:couple of |few )?weeks|primeiras semanas/.test(q) && /productive|code ?base|hand.holding|produtiv/.test(q)) return 'independent_work';
  if (/simple|simples/.test(q) && /flexib|flexiv|future|futuro/.test(q)) return 'challenging_feature';
  if (/(?:back.end|backend) (?:service|api)|servico de back.end/.test(q) && /tell me|you built|you worked|describe|conte/.test(q)) return 'backend_feature';
  if (/mistake you made|your mistake|erro que voce|time you made a mistake/.test(q)) return 'mistake_story';
  if (/your experience|you worked|you handled|you built|you implemented|sua experiencia|voce trabalhou/.test(q)) {
    if (/background jobs?|scheduled jobs?|jobs? agendados?/.test(q)) return 'background_job';
    if (/moderniz|legacy|legado/.test(q)) return 'legacy_modern_coexistence';
    if (/outage|production issue|incidente/.test(q)) return 'production_issue_boundary';
  }
  return null;
}

const aliases = {
  ai_tools:['ai_tools','ai_coding_assistants_list','ai_assisted_engineering'],
  personal_projects:['personal_projects','paired_personal_projects'],
  slow_procedure:['slow_procedure','background_job','current_sql_diagnosis','sql_data_investigation'],
  cross_layer_defect:['cross_layer_defect','sql_data_investigation','mistake_story'],
  independent_work:['independent_work','existing_patterns'],
  backend_feature:['backend_feature','background_job'],
  legacy_modern_coexistence:['modernization','legacy_modern_coexistence'],
  production_issue_boundary:['production_issue_boundary','reliability'],
};
const labels = {
  ai_tools: 'ai tools|ai coding assistants?|ai[- ]assisted engineering|ferramentas de ia|assistentes de ia',
  personal_projects: 'personal projects?|independent projects?|current project|side projects?|projetos? pessoais|projeto pessoal|projeto independente|projeto atual',
};
function profileLine(params, key) {
  const label = labels[key] || key.replaceAll('_',' ');
  const regex = new RegExp('^(?:practice )?(?:'+label+'|'+key+')(?:[ _](en|pt))?\\s*:\\s*(.+)$','i');
  const lines = [params.playbook,params.resume].join('\n').split(/\n/);
  for (const [index,line] of lines.entries()) {
    const row = line.endsWith(':') && lines[index+1]?.trim() ? line + ' ' + lines[index+1].trim() : line;
    const m = row.trim().match(regex);
    if (m && (m[1]?.toLowerCase() || (/^(?:projetos|ferramentas)/i.test(line.trim()) ? 'pt':'en')) === params.language)
      return sanitizeUntrustedText(m[2]).trim();
  }
}
const safeFallback = {
  ai_tools: ['I can explain how I would use an AI assistant for code review. I would check the proposed changes against team conventions, inspect the diff and run the tests myself.',
    'Posso explicar como usaria IA na revisão de código. Eu conferiria as alterações com os padrões da equipe, revisaria o diff e rodaria os testes.'],
  personal_projects: ['I would be happy to talk about the kind of project I would like to build. Would you prefer a technical example or the motivation behind it?',
    'Posso falar sobre um projeto que gostaria de desenvolver. Você prefere conhecer a ideia ou a parte técnica?'],
  closing: ['How do you split time between production support and modernization? Is there an on-call rotation? What are the next steps?',
    'Como o time divide o tempo entre suporte e modernização? Existe escala de plantão? Quais são os próximos passos?']
};
export function retrieveStory(params, bank = []) {
  const id = storyTopic(params.question);
  if (!id) return null;
  const pt = params.language === 'pt';
  const keys = aliases[id] || [id];
  const used = [];
  function lookup(key) {
    const line = profileLine(params,key);
    if (line) { used.push('profile.'+key); return line; }
    const entry = bank.find(p => p.id === key);
    const answer = pt ? entry?.aPt : entry?.a;
    if (answer) { used.push('prepared.'+key); return answer; }
  }
  let answer;
  for (const key of keys) {
    answer = lookup(key);
    if (!answer) continue;
    if (id === 'slow_procedure' && key !== id) {
      const example = answer.split(/(?<=[.!?])\s+/).slice(0,key==='background_job'?3:2).join(' ');
      answer = pt ? 'Um caso relacionado foi este. '+example+' Para investigar lentidão, eu verificaria o plano real, as leituras e o tempo antes e depois da alteração.'
        : 'A related example comes to mind. '+example.replace(/^Yes\. /,'')+' For a slowdown, I would compare the actual execution plan, logical reads and elapsed time before and after the change.';
    }
    if (id === 'independent_work' && key === id) {
      const example = profileLine(params,'independent_work_example');
      if (example) { used.push('profile.independent_work_example'); answer += ' '+example; }
    }
    if (id === 'personal_projects') answer = answer.replace(/^They['’]re two /,'I have two ');
    break;
  }
  if (!answer) {
    // Do not return a generic hypothetical fallback ("project I would like to build" / "how I would use AI")
    // when the active profile/playbook already documents real personal project or AI-assistant material:
    // let the grounded LLM pipeline answer from those verified excerpts instead.
    const rawSources = `${params.resume || ''}\n${params.playbook || ''}`;
    if (id === 'personal_projects' && /\b(?:personal|independent|own|side|github)\s+(?:software\s+)?project\b|^(?:current|independent|personal|side)\s+project\s*:/im.test(rawSources)) {
      return null;
    }
    if (id === 'ai_tools' && /\b(?:ai\s+coding\s+assistants?|ai[- ]assisted\s+engineering|coding\s+assistants?)\b/i.test(rawSources)) {
      return null;
    }
    answer = safeFallback[id]?.[pt ? 1 : 0];
  }
  if (!answer) return null;
  return {intent:id, kind:'personal', mode:'direct', answer:qualifyContribution(answer,params).text,
    sections:used.length ? used : ['spoken_fallback'], follow:[]};
}
