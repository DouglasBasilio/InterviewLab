// Synchronous pre-paint initializer for Studio Hybrid theme and adaptive shell layout.
// Loaded as an external same-origin script to satisfy strict CSP (script-src 'self', style-src 'self').
(function initStudioShellDataset() {
  const root = document.documentElement;
  const VALID_THEMES = { light: true, dark: true, dracula: true, monokai: true };
  let theme = 'dark';
  let layout = 'focus';
  let collapsed = 'false';
  let spoken = '18';
  let split = '44';

  try {
    const savedTheme = localStorage.getItem('interviewLab.theme');
    if (savedTheme && VALID_THEMES[savedTheme]) {
      theme = savedTheme;
    }
    const savedLayout = localStorage.getItem('interviewLab.layout');
    if (savedLayout === 'focus' || savedLayout === 'workspace') {
      layout = savedLayout;
    }
    if (localStorage.getItem('interviewLab.sidebarCollapsed') === 'true') {
      collapsed = 'true';
    }
    const savedSpoken = Number(localStorage.getItem('interviewLab.spokenSize'));
    if (Number.isInteger(savedSpoken) && savedSpoken >= 15 && savedSpoken <= 32) {
      spoken = String(savedSpoken);
    }
    const savedSplit = Number(localStorage.getItem('interviewLab.splitPct'));
    if (Number.isInteger(savedSplit) && savedSplit >= 35 && savedSplit <= 60) {
      split = String(savedSplit);
    }
  } catch {
    // Storage disabled or restricted; safe defaults remain active.
  }

  root.dataset.theme = theme;
  root.dataset.layout = layout;
  root.dataset.collapsed = collapsed;
  root.dataset.spoken = spoken;
  root.dataset.split = split;
})();
