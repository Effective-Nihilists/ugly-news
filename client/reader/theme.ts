// The reader's look: colors for light and dark (dark follows
// `prefers-color-scheme`), font stacks, and the font link. Screens read the
// colors as CSS variables (`var(--reader-bg)` and so on) once `installTheme`
// has run.

export interface ReaderColors {
  /** The landing page and menu background. */
  bg: string;
  /** Text on `bg`. */
  ink: string;
  /** Quiet text on `bg`. */
  soft: string;
  /** A filter chip that is off. */
  chip: string;
  /** A filter chip that is on. */
  on: string;
  /** Text on `on`. */
  onInk: string;
  /** The story page background. */
  page: string;
  /** Story text. */
  text: string;
  /** Bylines, dates, sources. */
  muted: string;
  /** Rules and borders on `page`. */
  line: string;
  /** A faint panel on `page`. */
  tint: string;
}

export const lightColors: ReaderColors = {
  bg: '#1d3bea',
  ink: '#fff',
  soft: '#d5dcff',
  chip: '#3a56f5',
  on: '#ffe873',
  onInk: '#101b5c',
  page: '#fff',
  text: '#0f1533',
  muted: '#59607d',
  line: '#dfe2ee',
  tint: '#eef0ff',
};

/** Night plum. */
export const darkColors: ReaderColors = {
  bg: '#2a1538',
  ink: '#f7effc',
  // Derived (not in the plan): soft is ink dimmed toward bg, as light's is.
  soft: '#d6c3e3',
  // Derived: chip is bg lifted one step, as light's #3a56f5 is over #1d3bea.
  chip: '#43255a',
  on: '#ff9fb8',
  onInk: '#3a0a1c',
  page: '#180c21',
  text: '#f4ecf8',
  muted: '#b7a5c2',
  // Derived: line and tint are faint plum steps above page.
  line: '#352441',
  tint: '#22132e',
};

/** Headlines, chips and controls. */
export const SANS_STACK =
  "'Schibsted Grotesk', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
/** Story text. */
export const SERIF_STACK = "Literata, Georgia, 'Times New Roman', serif";

export const FONT_HREF =
  'https://fonts.googleapis.com/css2?family=Literata:ital,opsz,wght@0,7..72,400..700;1,7..72,400..700&family=Schibsted+Grotesk:ital,wght@0,400..900;1,400..900&display=swap';

const KEYS: readonly (keyof ReaderColors)[] = [
  'bg',
  'ink',
  'soft',
  'chip',
  'on',
  'onInk',
  'page',
  'text',
  'muted',
  'line',
  'tint',
];

function vars(c: ReaderColors): string {
  return KEYS.map((k) => `--reader-${k}: ${c[k]};`).join(' ');
}

/** The CSS variables for both schemes, plus the two font stacks. */
export function themeCss(): string {
  return [
    `:root { ${vars(lightColors)} --reader-sans: ${SANS_STACK}; --reader-serif: ${SERIF_STACK}; color-scheme: light dark; }`,
    `@media (prefers-color-scheme: dark) { :root { ${vars(darkColors)} } }`,
  ].join('\n');
}

/** `var(--reader-…)` for a color, for inline styles. */
export function color(k: keyof ReaderColors): string {
  return `var(--reader-${k})`;
}

const STYLE_ID = 'reader-theme';
const LINK_ID = 'reader-fonts';

/** Adds the theme variables and the font link to the page, once. */
export function installTheme(doc: Document = document): void {
  if (!doc.getElementById(LINK_ID)) {
    const pre = doc.createElement('link');
    pre.rel = 'preconnect';
    pre.href = 'https://fonts.gstatic.com';
    pre.crossOrigin = 'anonymous';
    doc.head.appendChild(pre);
    const link = doc.createElement('link');
    link.id = LINK_ID;
    link.rel = 'stylesheet';
    link.href = FONT_HREF;
    doc.head.appendChild(link);
  }
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = themeCss();
    doc.head.appendChild(style);
  }
}
