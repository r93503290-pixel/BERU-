import type { ThemeAccentColor } from '../types';

export type PresetAccentColor = Exclude<ThemeAccentColor, 'custom'>;

export interface AccentContrastPalette {
  id: ThemeAccentColor;
  label: string;
  swatchHex: string;
  buttonBgHex: string;
  lightTextHex: string;
  darkTextHex: string;
}

export const ACCENT_CONTRAST_PALETTES: Record<PresetAccentColor, AccentContrastPalette> = {
  violet: {
    id: 'violet',
    label: 'Violet',
    swatchHex: '#8b5cf6',
    buttonBgHex: '#7c3aed',
    lightTextHex: '#7c3aed',
    darkTextHex: '#a78bfa',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald',
    swatchHex: '#10b981',
    buttonBgHex: '#047857',
    lightTextHex: '#047857',
    darkTextHex: '#34d399',
  },
  blue: {
    id: 'blue',
    label: 'Blue',
    swatchHex: '#3b82f6',
    buttonBgHex: '#2563eb',
    lightTextHex: '#2563eb',
    darkTextHex: '#60a5fa',
  },
  amber: {
    id: 'amber',
    label: 'Amber',
    swatchHex: '#f59e0b',
    buttonBgHex: '#b45309',
    lightTextHex: '#b45309',
    darkTextHex: '#fbbf24',
  },
};

export const CUSTOM_ACCENT_CSS_VAR_KEYS = [
  '--beru-accent-rgb',
  '--color-indigo-50',
  '--color-indigo-100',
  '--color-indigo-200',
  '--color-indigo-300',
  '--color-indigo-400',
  '--color-indigo-500',
  '--color-indigo-600',
  '--color-indigo-700',
  '--color-indigo-800',
  '--color-indigo-900',
  '--color-indigo-950',
  '--color-violet-50',
  '--color-violet-100',
  '--color-violet-200',
  '--color-violet-300',
  '--color-violet-400',
  '--color-violet-500',
  '--color-violet-600',
  '--color-violet-700',
  '--color-violet-800',
  '--color-violet-900',
  '--color-violet-950',
] as const;

const SURFACE_HEX = {
  buttonText: '#ffffff',
  lightSurface: '#ffffff',
  darkSurface: '#121620',
} as const;

export function normalizeHexColor(value: string | undefined | null): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split('')
      .map((ch) => ch + ch)
      .join('')
      .toLowerCase()}`;
  }
  return null;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex) || '#8b5cf6';
  const value = Number.parseInt(clean.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function rgbTupleToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHex(baseHex: string, targetHex: string, ratio: number): string {
  const [r1, g1, b1] = hexToRgbTuple(baseHex);
  const [r2, g2, b2] = hexToRgbTuple(targetHex);
  return rgbTupleToHex(r1 + (r2 - r1) * ratio, g1 + (g2 - g1) * ratio, b1 + (b2 - b1) * ratio);
}

export function buildCustomAccentCssVars(customHex: string | undefined): Record<string, string> {
  const base = normalizeHexColor(customHex) || '#8b5cf6';
  const [r, g, b] = hexToRgbTuple(base);
  const shades = {
    50: mixHex(base, '#ffffff', 0.92),
    100: mixHex(base, '#ffffff', 0.84),
    200: mixHex(base, '#ffffff', 0.68),
    300: mixHex(base, '#ffffff', 0.48),
    400: mixHex(base, '#ffffff', 0.28),
    500: base,
    600: mixHex(base, '#000000', 0.34),
    700: mixHex(base, '#000000', 0.46),
    800: mixHex(base, '#000000', 0.58),
    900: mixHex(base, '#000000', 0.7),
    950: mixHex(base, '#000000', 0.82),
  };

  return {
    '--beru-accent-rgb': `${r}, ${g}, ${b}`,
    '--color-indigo-50': shades[50],
    '--color-indigo-100': shades[100],
    '--color-indigo-200': shades[200],
    '--color-indigo-300': shades[300],
    '--color-indigo-400': shades[400],
    '--color-indigo-500': shades[500],
    '--color-indigo-600': shades[600],
    '--color-indigo-700': shades[700],
    '--color-indigo-800': shades[800],
    '--color-indigo-900': shades[900],
    '--color-indigo-950': shades[950],
    '--color-violet-50': shades[50],
    '--color-violet-100': shades[100],
    '--color-violet-200': shades[200],
    '--color-violet-300': shades[300],
    '--color-violet-400': shades[400],
    '--color-violet-500': shades[500],
    '--color-violet-600': shades[600],
    '--color-violet-700': shades[700],
    '--color-violet-800': shades[800],
    '--color-violet-900': shades[900],
    '--color-violet-950': shades[950],
  };
}

function srgbChannelToLinear(channel255: number): number {
  const srgb = channel255 / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid 6-digit hex color: ${hex}`);
  }
  const value = Number.parseInt(clean, 16);
  const r = srgbChannelToLinear((value >> 16) & 0xff);
  const g = srgbChannelToLinear((value >> 8) & 0xff);
  const b = srgbChannelToLinear(value & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const lumA = getRelativeLuminance(foregroundHex);
  const lumB = getRelativeLuminance(backgroundHex);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export interface AccentAccessibilityReport {
  accent: ThemeAccentColor;
  theme: 'dark' | 'light';
  buttonContrast: number;
  textContrast: number;
  minContrast: number;
  aaCompliant: boolean;
  aaaCompliant: boolean;
  level: 'AAA' | 'AA' | 'AA Large' | 'Fail';
}

export function evaluateAccentAccessibility(
  accent: ThemeAccentColor,
  theme: 'dark' | 'light',
  customHex?: string
): AccentAccessibilityReport {
  let palette: AccentContrastPalette;
  if (accent === 'custom') {
    const vars = buildCustomAccentCssVars(customHex);
    palette = {
      id: 'custom',
      label: 'Custom',
      swatchHex: vars['--color-indigo-500'],
      buttonBgHex: vars['--color-indigo-600'],
      lightTextHex: vars['--color-indigo-600'],
      darkTextHex: vars['--color-indigo-400'],
    };
  } else {
    palette = ACCENT_CONTRAST_PALETTES[accent] || ACCENT_CONTRAST_PALETTES.violet;
  }

  const buttonContrast = getContrastRatio(SURFACE_HEX.buttonText, palette.buttonBgHex);
  const textContrast =
    theme === 'light'
      ? getContrastRatio(palette.lightTextHex, SURFACE_HEX.lightSurface)
      : getContrastRatio(palette.darkTextHex, SURFACE_HEX.darkSurface);
  const minContrast = Math.min(buttonContrast, textContrast);
  const aaaCompliant = minContrast >= 7.0;
  const aaCompliant = minContrast >= 4.5;
  const level: AccentAccessibilityReport['level'] = aaaCompliant
    ? 'AAA'
    : aaCompliant
      ? 'AA'
      : minContrast >= 3.0
        ? 'AA Large'
        : 'Fail';

  return {
    accent: palette.id,
    theme,
    buttonContrast,
    textContrast,
    minContrast,
    aaCompliant,
    aaaCompliant,
    level,
  };
}
