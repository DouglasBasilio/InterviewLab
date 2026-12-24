// Centralized theme registry for InterviewLab V1 (extensible for future palettes such as Nord / Catppuccin).
export const THEME_STORAGE_KEY = 'interviewLab.theme';
export const LAST_DARK_THEME_KEY = 'interviewLab.lastDarkTheme';

export const THEMES = Object.freeze([
  Object.freeze({
    id: 'light',
    label: 'Light',
    shortLabel: 'Claro',
    description: 'Limpo e profissional',
    colorScheme: 'light',
  }),
  Object.freeze({
    id: 'dark',
    label: 'Dark',
    shortLabel: 'Escuro',
    description: 'Neutro · VS Code / GitHub',
    colorScheme: 'dark',
  }),
  Object.freeze({
    id: 'dracula',
    label: 'Dracula',
    shortLabel: 'Dracula',
    description: 'Escuro dev · Paleta Dracula',
    colorScheme: 'dark',
  }),
  Object.freeze({
    id: 'monokai',
    label: 'Monokai',
    shortLabel: 'Monokai',
    description: 'Escuro quente · Paleta Monokai',
    colorScheme: 'dark',
  }),
]);

export const THEME_IDS = Object.freeze(THEMES.map(t => t.id));
export const DEFAULT_THEME = 'dark';
export const DEFAULT_DARK_THEME = 'dark';

const THEME_BY_ID = new Map(THEMES.map(t => [t.id, t]));

export function isSupportedTheme(value) {
  return typeof value === 'string' && THEME_BY_ID.has(value);
}

export function normalizeTheme(value, fallback = DEFAULT_THEME) {
  const safeFallback = isSupportedTheme(fallback) ? fallback : DEFAULT_THEME;
  return isSupportedTheme(value) ? value : safeFallback;
}

export function getThemeMeta(value) {
  return THEME_BY_ID.get(normalizeTheme(value));
}

export function isDarkTheme(value) {
  return getThemeMeta(value).colorScheme === 'dark';
}

export function normalizeDarkTheme(value, fallback = DEFAULT_DARK_THEME) {
  if (isSupportedTheme(value) && isDarkTheme(value)) return value;
  return isSupportedTheme(fallback) && isDarkTheme(fallback) ? fallback : DEFAULT_DARK_THEME;
}

export function getNextQuickToggleTheme(currentTheme, lastDarkTheme = DEFAULT_DARK_THEME) {
  const current = normalizeTheme(currentTheme);
  if (isDarkTheme(current)) return 'light';
  return normalizeDarkTheme(lastDarkTheme);
}
