const NS = 'http://www.w3.org/2000/svg';
let diagramSequence = 0;

const svgElement = (name, attributes = {}) => {
  const element = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
};

export function createCleanArchitectureDiagram() {
  const arrowId = `architecture-arrow-${++diagramSequence}`;
  const figure = document.createElement('figure');
  figure.className = 'architecture-figure';
  const caption = document.createElement('figcaption');
  caption.textContent = 'Clean Architecture: dependências apontam para as regras internas';
  const svg = svgElement('svg', {
    viewBox: '0 0 920 570', role: 'img',
    'aria-label': 'Presentation chama casos de uso da camada Application. Application coordena regras do Domain. Infrastructure implementa interfaces necessárias para banco, mensageria e serviços externos, sem fazer o Domain depender desses detalhes.'
  });
  const defs = svgElement('defs');
  const marker = svgElement('marker', { id: arrowId, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
  marker.append(svgElement('path', { d: 'M 0 0 L 10 5 L 0 10 z' })); defs.append(marker); svg.append(defs);
  const path = d => svg.append(svgElement('path', { d, class: 'architecture-edge', 'marker-end': `url(#${arrowId})` }));
  const node = (x, y, width, height, label, kind = '') => {
    const group = svgElement('g', { class: `architecture-node ${kind}` });
    const rect = svgElement('rect', { x, y, width, height });
    const text = svgElement('text', { x: x + width / 2, y: y + height / 2 });
    const lines = label.split('\n');
    lines.forEach((line, index) => {
      const span = svgElement('tspan', { x: x + width / 2, dy: index ? 20 : `${-(lines.length - 1) * 10}px` });
      span.textContent = line; text.append(span);
    });
    group.append(rect, text); svg.append(group);
  };
  path('M 460 100 L 460 155');
  path('M 460 235 L 460 290');
  path('M 680 425 L 590 425');
  path('M 700 390 C 700 235 640 195 590 195');
  node(300, 20, 320, 80, 'Presentation\nAngular UI and API', 'presentation');
  node(300, 155, 320, 80, 'Application\nuse cases and orchestration', 'application');
  node(300, 290, 320, 90, 'Domain\nbusiness concepts and rules', 'domain');
  node(680, 385, 210, 80, 'Infrastructure\nSQL, messaging, external services', 'infrastructure');
  const note = svgElement('text', { x: '460', y: '520', class: 'architecture-note' });
  note.textContent = 'Regra principal: Domain não depende de UI, banco ou frameworks'; svg.append(note);
  figure.append(caption, svg);
  return figure;
}

/** Renders any validated diagram spec from the active dataset (nodes, edges, caption, note). */
export function createCurrentArchitectureDiagram(spec) {
  if (!spec) { const note=document.createElement('p'); note.textContent='No verified project architecture provided.'; return note; }
  const arrowId = `architecture-arrow-${++diagramSequence}`;
  const figure = document.createElement('figure');
  figure.className = 'architecture-figure';
  const caption = document.createElement('figcaption');
  caption.textContent = spec.caption;
  const svg = svgElement('svg', {
    viewBox: spec.viewBox || '0 0 980 650', role: 'img',
    'aria-label': spec.ariaLabel
  });
  const defs = svgElement('defs');
  const marker = svgElement('marker', { id: arrowId, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
  marker.append(svgElement('path', { d: 'M 0 0 L 10 5 L 0 10 z' })); defs.append(marker); svg.append(defs);
  const path = d => svg.append(svgElement('path', { d, class: 'architecture-edge', 'marker-end': `url(#${arrowId})` }));
  const node = (x, y, width, height, label, kind = '') => {
    const group = svgElement('g', { class: `architecture-node ${kind}` });
    const rect = svgElement('rect', { x, y, width, height });
    const text = svgElement('text', { x: x + width / 2, y: y + height / 2 });
    const lines = label.split('\n');
    lines.forEach((line, index) => {
      const span = svgElement('tspan', { x: x + width / 2, dy: index ? 20 : `${-(lines.length - 1) * 10}px` });
      span.textContent = line; text.append(span);
    });
    group.append(rect, text); svg.append(group);
  };

  for (const args of spec.edges) path(...args);
  for (const args of spec.nodes) node(...args);
  if (spec.note) {
    const note = svgElement('text', { x: String(spec.noteX ?? 490), y: String(spec.noteY ?? 630), class: 'architecture-note' });
    note.textContent = spec.note; svg.append(note);
  }
  figure.append(caption, svg);
  return figure;
}

export const createSpecDiagram = createCurrentArchitectureDiagram;
