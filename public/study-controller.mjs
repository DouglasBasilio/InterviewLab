import { createCleanArchitectureDiagram, createCurrentArchitectureDiagram } from './architecture-diagram.mjs?v=20261117-generic';

const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function matchesStudyArea(card, area) {
  if (!area || area === 'all') return true;
  const cat = norm(card.category);
  const qText = norm((card.questions || []).join(' '));
  if (area === 'guided') return Boolean(card.lesson);
  if (area === 'diagrams') return Boolean(card.lesson?.diagram);
  if (area === 'architecture') {
    return Boolean(card.lesson?.diagram) || /arquitetura|solid|distribu|design|ddd|clean/.test(cat) || /architecture|solid|cqrs|microservice|idempoten|scal/.test(qText);
  }
  if (area === 'coding') {
    return /c#|sql|react|angular|typescript|concorrenc|oop|teste|rest/.test(cat);
  }
  if (area === 'behavioral') {
    return card.kind === 'personal' || /carreira|lideranc|comportament/.test(cat);
  }
  return true;
}

export async function initStudyWorkspace({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  prefix = '',
  dataOverride = null,
} = {}) {
  const $ = id => doc?.getElementById(`${prefix}${id}`) || null;
  const el = (tag, text, className) => {
    const n = doc.createElement(tag);
    if (text != null) n.textContent = text;
    if (className) n.className = className;
    return n;
  };

  let activeArea = 'all';

  try {
    let data = dataOverride || win?.__INTERVIEWLAB_PREPARATION__;
    if (!data) {
      const res = await fetch('/api/preparation', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    }

    if (win?.location?.protocol === 'file:') {
      const back = $('backLink');
      if (back) {
        back.removeAttribute('href');
        back.textContent = 'Interview Lab · estudo offline';
      }
    }

    const { profile, cards = [], counts = { total: 0, lessons: 0, personal: 0 }, references = [] } = data;
    const statsEl = $('stats');
    if (statsEl) {
      statsEl.replaceChildren(
        ...[[counts.total, ' respostas no banco'], [counts.lessons, ' explicações guiadas'], [counts.personal, ' modelos pessoais']].map(([n, t]) => {
          const s = el('span', null, 'stat');
          s.append(el('strong', String(n)), doc.createTextNode(t));
          return s;
        })
      );
    }

    const profileEl = $('profile');
    if (profileEl && profile) {
      profileEl.replaceChildren();
      const fit = el('div', null, 'fit-grid');
      for (const item of profile.fit || []) {
        const block = el('section', null, 'study-fit-item');
        block.append(el('h3', item.area), el('p', item.evidence), el('p', `Pratique: ${item.practice}`, 'subtle'));
        fit.append(block);
      }
      const checks = el('ul');
      (profile.checks || []).forEach(s => checks.append(el('li', s)));
      const headerLine = [profile.name, profile.role, profile.requisition].filter(Boolean).join(' · ');
      if (headerLine) profileEl.append(el('p', headerLine));
      if ((profile.fit || []).length) profileEl.append(fit);
      if ((profile.checks || []).length) {
        profileEl.append(el('h3', 'Antes de usar como experiência pessoal'), checks);
      } else if (!cards.length) {
        profileEl.append(el('p', 'Modo genérico ativo: nenhum perfil pessoal carregado. Configure um dataset privado local para estudar conexões pessoais.', 'subtle'));
      }
    }

    const sessionsEl = $('sessions');
    if (sessionsEl) {
      sessionsEl.replaceChildren();
      const planItems = profile?.plan?.length
        ? profile.plan
        : [
            'Leia a pergunta em inglês e estruture sua resposta em voz alta em até 60–90 segundos.',
            'Revele a resposta modelo e compare clareza técnica, vocabulário e concisão.',
            'Explique pelo menos um trade-off arquitetural ou limitação operacional.',
            'Responda à pergunta complementar sem inventar métricas ou experiências não confirmadas.',
          ];
      planItems.forEach(s => sessionsEl.append(el('li', s)));
    }

    const sourcesEl = $('sources');
    if (sourcesEl) {
      sourcesEl.replaceChildren();
      const srcItems = profile?.sources?.length ? profile.sources : ['Modo genérico local (sem dataset privado configurado).'];
      srcItems.forEach(s => sourcesEl.append(el('li', s)));
    }

    const refsEl = $('references');
    if (refsEl) {
      refsEl.replaceChildren();
      if (references.length) {
        references.forEach(ref => {
          const li = el('li');
          const a = el('a', ref.title);
          a.href = ref.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          li.append(a);
          refsEl.append(li);
        });
      } else {
        refsEl.append(el('li', 'Nenhuma referência externa carregada neste conjunto.', 'subtle'));
      }
    }

    const catSelect = $('category');
    if (catSelect) {
      const firstOpt = el('option', 'Todos os temas');
      firstOpt.value = '';
      catSelect.replaceChildren(firstOpt);
      for (const category of [...new Set(cards.map(c => c.category))].sort((a, b) => a.localeCompare(b, 'pt-BR'))) {
        const option = el('option', category);
        option.value = category;
        catSelect.append(option);
      }
    }

    // If there are cards, but zero guided lessons, uncheck priority filter automatically so topics are immediately visible
    const priorityCheck = $('priority');
    if (priorityCheck && cards.length > 0 && !cards.some(c => c.lesson)) {
      priorityCheck.checked = false;
    }

    const index = new Map(
      cards.map(c => [
        c.id,
        norm([
          c.category,
          ...(c.questions || []),
          c.answer,
          c.lesson?.explain || '',
          c.lesson?.connection || '',
          c.lesson?.clarify || '',
          c.lesson?.assumption || '',
          ...(c.lesson?.scale || []),
        ].join(' ')),
      ])
    );

    function filtered() {
      const searchVal = $('search')?.value || '';
      const tokens = norm(searchVal).trim().split(/\s+/).filter(Boolean);
      const onlyGuided = Boolean($('priority')?.checked);
      const selectedCat = $('category')?.value || '';
      return cards.filter(c =>
        (!onlyGuided || c.lesson) &&
        (!selectedCat || c.category === selectedCat) &&
        matchesStudyArea(c, activeArea) &&
        tokens.every(t => index.get(c.id)?.includes(t))
      );
    }

    function block(parent, title, text, cls = '') {
      if (text) parent.append(el('h3', title), el('p', text, cls));
    }

    function makeCard(c) {
      const card = el('article', null, 'card study-topic-card');
      card.id = `${prefix}topic-${c.id}`;
      const metaRow = el('div', null, 'study-card-head');
      metaRow.append(
        el('p', `${c.category} · ${c.lesson ? 'Estudo guiado' : c.kind === 'personal' ? 'Modelo pessoal' : 'Revisão técnica'}`, 'meta'),
        el('span', c.kind === 'personal' ? 'Pessoal' : c.lesson?.diagram ? 'Com diagrama' : 'Técnico', `badge ${c.kind === 'personal' ? 'error' : c.lesson ? 'accent' : ''}`.trim())
      );
      card.append(metaRow, el('h2', c.questions[0]));

      if (c.lesson) {
        block(card, 'Entenda em português', c.lesson.explain);
        block(card, 'Como conectar ao seu histórico', c.lesson.connection);
        if (c.lesson.clarify) block(card, 'Comece esclarecendo os requisitos', c.lesson.clarify, 'spoken clarification');
        if (c.lesson.assumption) block(card, 'Premissa se o entrevistador não definir os números', c.lesson.assumption, 'assumption');
        if (c.lesson.diagram === 'clean-architecture') {
          card.append(createCleanArchitectureDiagram());
        } else if (c.lesson.diagram) {
          const key = String(c.lesson.diagram).replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
          if (data.diagrams?.[key]) card.append(createCurrentArchitectureDiagram(data.diagrams[key]));
        }
        if (c.lesson.scale?.length) {
          card.append(el('h3', 'Pontos de escala e confiabilidade'));
          const list = el('ul', null, 'scale-points');
          c.lesson.scale.forEach(item => list.append(el('li', item)));
          card.append(list);
        }
      }

      const answer = el('details', null, 'study-answer-details');
      answer.append(el('summary', 'Abrir resposta em inglês'));
      const spoken = el('p', c.answer, 'spoken');
      spoken.lang = 'en';
      answer.append(spoken);
      const copy = el('button', 'Copiar resposta', 'copy ghost');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(c.answer);
          copy.textContent = 'Copiada';
        } catch {
          copy.textContent = 'Selecione o texto para copiar';
        }
      });
      answer.append(copy);
      card.append(answer);

      if (c.lesson) {
        block(card, 'Cuidado com esta afirmação', c.lesson.pitfall, 'pitfall');
        if (c.lesson.followup) {
          const extra = el('details');
          extra.append(el('summary', 'Praticar uma pergunta complementar'));
          const q = el('p', c.lesson.followup.q, 'follow-q');
          q.lang = 'en';
          const a = el('details');
          a.append(el('summary', 'Abrir resposta complementar'));
          const followSpoken = el('p', c.lesson.followup.a, 'spoken');
          followSpoken.lang = 'en';
          a.append(followSpoken);
          extra.append(q, a);
          card.append(extra);
        }
      }

      if (c.follow?.length) {
        const more = el('details');
        more.append(el('summary', 'Outras perguntas para praticar'));
        c.follow.forEach(q => {
          const p = el('p', q);
          p.lang = 'en';
          more.append(p);
        });
        card.append(more);
      }

      card.append(el('p', c.provenance, 'origin'));
      return card;
    }

    function render(random = false) {
      const list = filtered();
      const shown = random && list.length ? [list[Math.floor(Math.random() * list.length)]] : list;
      const cardsEl = $('cards');
      if (cardsEl) cardsEl.replaceChildren(...shown.map(makeCard));
      const emptyEl = $('empty');
      if (emptyEl) {
        emptyEl.hidden = Boolean(shown.length);
        if (!cards.length) {
          emptyEl.textContent = 'Nenhum cartão de estudo carregado neste ambiente (modo genérico sem dataset privado). Você ainda pode revisar o diagrama de Clean Architecture abaixo ou praticar perguntas técnicas diretamente no Copiloto.';
        } else {
          emptyEl.textContent = 'Nenhuma pergunta encontrada. Tente outro termo, mude a área ou desmarque o filtro de explicações guiadas.';
        }
      }
      const countEl = $('count');
      if (countEl) {
        countEl.textContent = `${shown.length} de ${list.length} perguntas no filtro · ${cards.length} no banco`;
      }
      const randomBtn = $('random');
      if (randomBtn) randomBtn.disabled = !list.length;
    }

    // Optional reference architecture diagram showcase when in generic mode or architecture tab
    const refDiagramHost = $('architectureShowcase');
    if (refDiagramHost) {
      refDiagramHost.replaceChildren(createCleanArchitectureDiagram());
    }

    const areaBar = $('areaTabs');
    if (areaBar) {
      areaBar.querySelectorAll('button[data-study-area]').forEach(btn => {
        btn.addEventListener('click', () => {
          activeArea = btn.dataset.studyArea || 'all';
          if (activeArea !== 'guided' && activeArea !== 'all' && $('priority')?.checked && !filtered().length) {
            $('priority').checked = false;
          }
          areaBar.querySelectorAll('button[data-study-area]').forEach(b => {
            b.setAttribute('aria-pressed', String(b === btn));
          });
          render();
        });
      });
    }

    $('search')?.addEventListener('input', () => render());
    $('category')?.addEventListener('change', () => render());
    $('priority')?.addEventListener('change', () => render());
    $('random')?.addEventListener('click', () => render(true));
    $('showAll')?.addEventListener('click', () => {
      if ($('search')) $('search').value = '';
      if ($('category')) $('category').value = '';
      if ($('priority')) $('priority').checked = false;
      activeArea = 'all';
      areaBar?.querySelectorAll('button[data-study-area]').forEach(b => {
        b.setAttribute('aria-pressed', String(b.dataset.studyArea === 'all'));
      });
      render();
    });

    render();
    return { render, cardsCount: cards.length };
  } catch (error) {
    const statsEl = $('stats');
    if (statsEl) statsEl.textContent = 'Material indisponível';
    const errEl = $('error');
    if (errEl) {
      errEl.textContent = `Não foi possível abrir a preparação. Reinicie o app ou use a versão offline. ${error.message}`;
      errEl.hidden = false;
    }
    return { render: () => {}, cardsCount: 0, error };
  }
}
