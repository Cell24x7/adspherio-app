/**
 * CSS overrides of a native ad unit (NAT-02, plan 14 N8). The publisher's CSS is **parsed with a
 * strict allow-list and written out again**; it is never filtered with a regex and passed on.
 * Only the re-serialised output is stored and sent to the tag, which puts it inside the unit's
 * shadow root (N11), so it can never reach the publisher's page, and adds the label's own style
 * element after it (N12).
 *
 * What is accepted:
 * - plain rule blocks `selector, selector { property: value; … }`; no comments, no at-rules, no
 *   nesting, printable ASCII only, no `\` escapes (so no unicode escapes either), no `<` or `>`
 * - selectors: up to 3 of the allowed classes joined by spaces (descendant), each optionally
 *   with `:hover` on card, title and button; never `.adsp-label`, `*`, ids, tags or attributes
 * - properties: the fixed list below; `object-fit` only on `.adsp-img`
 * - values: letters, digits, spaces and `# % . , ( ) ' " -`; functions only `rgb()` and `hsl()`
 *   with three numbers; colours `#rgb`, `#rrggbb` or a basic colour name; no negative numbers;
 *   quotes only around font names; `!important` is dropped; font sizes of at least 10px (0.75em,
 *   75%)
 *
 * Security review (plan 14, H1 and M1): nothing may hide the label or cover a card that still
 * counts as seen, so
 * - the CSS-wide keywords (`inherit`, `initial`, `unset`, `revert`, `revert-layer`) and the CSS
 *   system colours are refused in every value
 * - `color` and `background-color` take one colour the sanitiser can read; a text colour needs a
 *   contrast of at least 3:1 with the background set on the same rule, else with the nearest
 *   background set on the element or its parents (`.adsp-card`, then `.adsp-unit`)
 * - `text-decoration` is only `none` or `underline`
 * - no `box-shadow`; padding, margin and gap at most 48px, border widths at most 8px and
 *   letter-spacing at most 4px (0.25em), in px
 * The same function runs in the web form and in the API, so both show the same errors.
 */
import { NATIVE_UNIT_RULES } from '../constants/native';

/** Classes a publisher may style. The label (`.adsp-label`) is never one of them. */
export const NATIVE_CSS_CLASSES = [
  'adsp-unit',
  'adsp-card',
  'adsp-img',
  'adsp-title',
  'adsp-body',
  'adsp-brand',
  'adsp-cta',
  'adsp-heading',
] as const;

/** Classes that may take `:hover`. */
export const NATIVE_CSS_HOVER_CLASSES = ['adsp-card', 'adsp-title', 'adsp-cta'] as const;

/**
 * Properties a publisher may set. Nothing that hides, moves or replaces content, and no
 * `box-shadow` (a wide shadow could cover other cards, security review M1).
 */
export const NATIVE_CSS_PROPERTIES = [
  'color',
  'background-color',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-color',
  'border-width',
  'border-style',
  'border-radius',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'gap',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
  'text-align',
  'text-decoration',
  'object-fit',
] as const;

export const NATIVE_CSS_MIN_FONT_PX = 10;
/** Largest padding, margin and gap (px), border width (px) and letter-spacing (px). */
export const NATIVE_CSS_MAX_SPACE_PX = 48;
export const NATIVE_CSS_MAX_BORDER_PX = 8;
export const NATIVE_CSS_MAX_LETTER_SPACING_PX = 4;
/** Smallest contrast between a text colour and its background. */
export const NATIVE_CSS_MIN_CONTRAST = 3;

export interface NativeCssResult {
  /** The re-serialised CSS (empty when there are errors or nothing to keep). */
  css: string;
  /** Plain-language problems; the CSS is refused as a whole when there is any. */
  errors: string[];
}

const MAX_RULES = 50;
const MAX_DECLARATIONS = 200;
const MAX_SELECTOR_PARTS = 3;
const MAX_VALUE_LENGTH = 200;
const MAX_ERRORS = 5;

const CLASSES: ReadonlySet<string> = new Set(NATIVE_CSS_CLASSES);
const HOVER: ReadonlySet<string> = new Set(NATIVE_CSS_HOVER_CLASSES);
const PROPERTIES: ReadonlySet<string> = new Set(NATIVE_CSS_PROPERTIES);
/** Words refused with their own message, even where the generic rules would refuse them too. */
const BLOCKED_WORDS = ['url', 'expression', 'var', 'attr', 'image-set', 'env', 'calc', 'import'];
/** CSS-wide keywords: they would take the value from the page or the browser instead. */
const CSS_WIDE_KEYWORDS = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'];
/** CSS system colours (current and deprecated): their value depends on the browser and the OS. */
const SYSTEM_COLOURS = [
  'accentcolor',
  'accentcolortext',
  'activetext',
  'buttonborder',
  'buttonface',
  'buttontext',
  'canvas',
  'canvastext',
  'field',
  'fieldtext',
  'graytext',
  'highlight',
  'highlighttext',
  'linktext',
  'mark',
  'marktext',
  'selecteditem',
  'selecteditemtext',
  'visitedtext',
  'activeborder',
  'activecaption',
  'appworkspace',
  'background',
  'buttonhighlight',
  'buttonshadow',
  'captiontext',
  'inactiveborder',
  'inactivecaption',
  'inactivecaptiontext',
  'infobackground',
  'infotext',
  'menu',
  'menutext',
  'scrollbar',
  'threeddarkshadow',
  'threedface',
  'threedhighlight',
  'threedlightshadow',
  'threedshadow',
  'window',
  'windowframe',
  'windowtext',
];
/** The colour names the sanitiser can read (others are refused, so contrast can be checked). */
const NAMED_COLOURS: Readonly<Record<string, string>> = {
  black: '#000000',
  white: '#ffffff',
  gray: '#808080',
  grey: '#808080',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  dimgray: '#696969',
  dimgrey: '#696969',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  silver: '#c0c0c0',
  whitesmoke: '#f5f5f5',
  red: '#ff0000',
  darkred: '#8b0000',
  maroon: '#800000',
  crimson: '#dc143c',
  tomato: '#ff6347',
  coral: '#ff7f50',
  orange: '#ffa500',
  gold: '#ffd700',
  yellow: '#ffff00',
  olive: '#808000',
  lime: '#00ff00',
  green: '#008000',
  darkgreen: '#006400',
  teal: '#008080',
  aqua: '#00ffff',
  cyan: '#00ffff',
  blue: '#0000ff',
  navy: '#000080',
  darkblue: '#00008b',
  royalblue: '#4169e1',
  steelblue: '#4682b4',
  skyblue: '#87ceeb',
  purple: '#800080',
  indigo: '#4b0082',
  fuchsia: '#ff00ff',
  magenta: '#ff00ff',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  beige: '#f5f5dc',
  ivory: '#fffff0',
};
const BORDER_STYLES: ReadonlySet<string> = new Set([
  'none',
  'hidden',
  'dotted',
  'dashed',
  'solid',
  'double',
  'groove',
  'ridge',
  'inset',
  'outset',
]);
const BORDER_WIDTH_KEYWORDS: ReadonlySet<string> = new Set(['thin', 'medium', 'thick']);
const FUNCTIONS: ReadonlySet<string> = new Set(['rgb', 'hsl']);
const FONT_SIZE_KEYWORDS: ReadonlySet<string> = new Set([
  'small',
  'medium',
  'large',
  'x-large',
  'xx-large',
  'xxx-large',
  'larger',
]);
/** Parents of each class in the unit's markup, nearest first (for the background of a text). */
const PARENTS: Readonly<Record<string, readonly string[]>> = {
  'adsp-unit': [],
  'adsp-heading': ['adsp-unit'],
  'adsp-card': ['adsp-unit'],
  'adsp-img': ['adsp-card', 'adsp-unit'],
  'adsp-title': ['adsp-card', 'adsp-unit'],
  'adsp-body': ['adsp-card', 'adsp-unit'],
  'adsp-brand': ['adsp-card', 'adsp-unit'],
  'adsp-cta': ['adsp-card', 'adsp-unit'],
};
/** Stands for a checked quoted name or rgb()/hsl() call in a value (never typed: input is ASCII). */
const PLACEHOLDER = '\u0001';

class CssError extends Error {}

const short = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};
const hasWord = (text: string, word: string) =>
  new RegExp(`(^|[^a-z-])${word}([^a-z-]|$)`).test(text);

// --- Colours ---

type Rgb = readonly [number, number, number];

const clamp = (value: number) => Math.min(255, Math.max(0, value));
const channel = (text: string) =>
  clamp(text.endsWith('%') ? Number(text.slice(0, -1)) * 2.55 : Number(text));

function hexColour(hex: string): Rgb {
  const digits =
    hex.length === 4
      ? hex
          .slice(1)
          .split('')
          .map((digit) => digit + digit)
      : [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)];
  return [parseInt(digits[0]!, 16), parseInt(digits[1]!, 16), parseInt(digits[2]!, 16)] as const;
}

function hslColour(hue: number, saturation: number, lightness: number): Rgb {
  const s = Math.min(100, saturation) / 100;
  const l = Math.min(100, lightness) / 100;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [clamp(f(0) * 255), clamp(f(8) * 255), clamp(f(4) * 255)] as const;
}

/** A colour as red, green and blue (0–255), or null when it is not one the sanitiser can read. */
function parseColour(text: string): Rgb | null {
  const value = text.trim().toLowerCase();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(value)) return hexColour(value);
  // Own keys only: `constructor` and the like are not colours.
  if (Object.hasOwn(NAMED_COLOURS, value)) return hexColour(NAMED_COLOURS[value]!);
  const number = '\\s*(\\d+(?:\\.\\d+)?%?)\\s*';
  const rgb = new RegExp(`^rgb\\(${number},${number},${number}\\)$`).exec(value);
  if (rgb) return [channel(rgb[1]!), channel(rgb[2]!), channel(rgb[3]!)] as const;
  const hsl = new RegExp(`^hsl\\(${number},${number},${number}\\)$`).exec(value);
  if (hsl) {
    const [hue, saturation, lightness] = [hsl[1]!, hsl[2]!, hsl[3]!].map((part) =>
      Number(part.replace('%', '')),
    );
    return hslColour(hue! % 360, saturation!, lightness!);
  }
  return null;
}

/** WCAG relative luminance. */
function luminance([red, green, blue]: Rgb): number {
  const linear = (value: number) => {
    const c = value / 255;
    return c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);
}

/** WCAG contrast ratio, 1 (same) to 21 (black on white). */
function contrastRatio(first: Rgb, second: Rgb): number {
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}

const COLOUR_HELP = 'Use #rgb, #rrggbb, rgb(), hsl() or a basic colour name such as black or navy';

function colourOf(property: string, value: string): Rgb {
  const colour = parseColour(value);
  if (!colour)
    throw new CssError(
      `"${short(value)}" is not a colour the ${property} can take. ${COLOUR_HELP}`,
    );
  return colour;
}

// --- Selectors and values ---

interface Selectors {
  text: string;
  imageOnly: boolean;
  /** The class each selector styles (its last part, without `:hover`). */
  targets: string[];
}

/** One selector list → its normalised text. Throws CssError. */
function parseSelectors(text: string): Selectors {
  const list = text.split(',').map((item) => item.trim().replace(/\s+/g, ' '));
  let imageOnly = true;
  const targets: string[] = [];
  for (const selector of list) {
    if (!selector) throw new CssError('A selector is missing before "{" or after ","');
    const parts = selector.split(' ');
    if (parts.length > MAX_SELECTOR_PARTS)
      throw new CssError(`The selector "${short(selector)}" is too long (at most 3 classes)`);
    let last = '';
    for (const part of parts) {
      const match = /^\.([a-z-]+)(:hover)?$/.exec(part);
      if (part.includes('adsp-label'))
        throw new CssError('The "Sponsored"/"Ad" label (.adsp-label) cannot be styled');
      if (!match || !CLASSES.has(match[1]!))
        throw new CssError(
          `The selector "${short(selector)}" is not allowed. Use .adsp-unit, .adsp-card, .adsp-img, .adsp-title, .adsp-body, .adsp-brand, .adsp-cta or .adsp-heading`,
        );
      if (match[2] && !HOVER.has(match[1]!))
        throw new CssError(`":hover" works only on .adsp-card, .adsp-title and .adsp-cta`);
      last = match[1]!;
    }
    if (last !== 'adsp-img') imageOnly = false;
    targets.push(last);
  }
  return { text: list.join(','), imageOnly, targets };
}

function checkFontSize(value: string): void {
  const lower = value.toLowerCase();
  if (FONT_SIZE_KEYWORDS.has(lower)) return;
  const match = /^(\d+(?:\.\d+)?)(px|em|rem|%)$/.exec(lower);
  const size = match ? Number(match[1]) : NaN;
  const unit = match?.[2];
  const big =
    (unit === 'px' && size >= NATIVE_CSS_MIN_FONT_PX) ||
    ((unit === 'em' || unit === 'rem') && size >= 0.75) ||
    (unit === '%' && size >= 75);
  if (!big)
    throw new CssError(
      `The font size "${short(value)}" is too small or not allowed. Use at least ${String(NATIVE_CSS_MIN_FONT_PX)}px (or 0.75em, 75%)`,
    );
}

/** `0` or a px length of at most `max`. */
const pxAtMost = (token: string, max: number) => {
  if (/^0(\.0+)?$/.test(token)) return true;
  const match = /^(\d+(?:\.\d+)?)px$/.exec(token);
  return match !== null && Number(match[1]) <= max;
};

/** A colour word in a border value: a checked rgb()/hsl(), a #colour or a known name. */
const isColourToken = (token: string) =>
  token === PLACEHOLDER || /^#/.test(token) || Object.hasOwn(NAMED_COLOURS, token);

/**
 * Size limits and the words each property may take (security review H1, M1). `tokens` are the
 * value's lower-cased words, with checked rgb()/hsl() calls and quoted names as PLACEHOLDER.
 */
function checkProperty(property: string, value: string, tokens: string[]): void {
  const space = NATIVE_CSS_MAX_SPACE_PX;
  const border = NATIVE_CSS_MAX_BORDER_PX;
  if (property === 'padding' || property.startsWith('padding-')) {
    if (!tokens.every((token) => pxAtMost(token, space)))
      throw new CssError(`"${property}" takes px values of at most ${String(space)}px`);
  } else if (property === 'margin' || property.startsWith('margin-')) {
    if (!tokens.every((token) => token === 'auto' || pxAtMost(token, space)))
      throw new CssError(`"${property}" takes px values of at most ${String(space)}px, or auto`);
  } else if (property === 'gap') {
    if (!tokens.every((token) => pxAtMost(token, space)))
      throw new CssError(`"gap" takes px values of at most ${String(space)}px`);
  } else if (property === 'border-width') {
    if (!tokens.every((token) => BORDER_WIDTH_KEYWORDS.has(token) || pxAtMost(token, border)))
      throw new CssError(`"border-width" takes px values of at most ${String(border)}px`);
  } else if (property === 'border-style') {
    if (!tokens.every((token) => BORDER_STYLES.has(token)))
      throw new CssError(`"${short(value)}" is not a border style. Use solid, dashed or dotted`);
  } else if (property === 'border-color') {
    for (const token of tokens) if (token !== PLACEHOLDER) colourOf(property, token);
  } else if (property === 'border' || property.startsWith('border-')) {
    if (property === 'border-radius') return;
    for (const token of tokens) {
      if (/^[\d.]/.test(token)) {
        if (!pxAtMost(token, border))
          throw new CssError(`Border widths take px values of at most ${String(border)}px`);
      } else if (!BORDER_STYLES.has(token) && !BORDER_WIDTH_KEYWORDS.has(token)) {
        if (!isColourToken(token)) colourOf(property, token);
      }
    }
  } else if (property === 'letter-spacing') {
    const match = /^(\d+(?:\.\d+)?)(px|em|rem)$/.exec(tokens.join(' '));
    const ok =
      tokens.length === 1 &&
      (tokens[0] === 'normal' ||
        pxAtMost(tokens[0]!, NATIVE_CSS_MAX_LETTER_SPACING_PX) ||
        (match !== null && match[2] !== 'px' && Number(match[1]) <= 0.25));
    if (!ok)
      throw new CssError(
        `"letter-spacing" takes at most ${String(NATIVE_CSS_MAX_LETTER_SPACING_PX)}px (or 0.25em)`,
      );
  } else if (property === 'text-decoration') {
    if (tokens.length !== 1 || (tokens[0] !== 'none' && tokens[0] !== 'underline'))
      throw new CssError('"text-decoration" can only be none or underline');
  } else if (property === 'color') {
    if (/^(transparent|currentcolor)$/.test(tokens.join(' ')))
      throw new CssError('The text colour must be a real colour');
    colourOf('text colour', value);
  } else if (property === 'background-color') {
    if (tokens.join(' ') !== 'transparent') colourOf('background colour', value);
  }
}

/** One value → its normalised text. Throws CssError. */
function checkValue(property: string, raw: string): string {
  const value = raw.replace(/!\s*important\s*$/i, '').trim();
  if (!value) throw new CssError(`"${property}" has no value`);
  if (value.length > MAX_VALUE_LENGTH) throw new CssError(`The value of "${property}" is too long`);
  const lower = value.toLowerCase();
  for (const word of BLOCKED_WORDS)
    if (hasWord(lower, word)) throw new CssError(`"${word}" is not allowed in CSS values`);
  if (!/^[A-Za-z0-9 #%.,()'"-]+$/.test(value))
    throw new CssError(
      `The value of "${property}" has characters that are not allowed. Use letters, digits, spaces and # % . , ( ) ' " -`,
    );

  // Quoted text: font names only, made of letters, digits, spaces and dashes.
  let rest = value.replace(/"([^"]*)"|'([^']*)'/g, (_all, double?: string, single?: string) => {
    const inner = double ?? single ?? '';
    if (property !== 'font-family') throw new CssError('Quotes are allowed only around font names');
    if (!/^[A-Za-z0-9 -]+$/.test(inner))
      throw new CssError('A quoted font name may have only letters, digits, spaces and dashes');
    return PLACEHOLDER;
  });
  if (/["']/.test(rest)) throw new CssError(`A quote in "${property}" is not closed`);

  // Functions: rgb() and hsl() with three numbers (no alpha, so text cannot be made invisible).
  rest = rest.replace(/([a-zA-Z-]*)\(([^()]*)\)/g, (_all, name: string, args: string) => {
    if (!FUNCTIONS.has(name.toLowerCase()))
      throw new CssError(
        `"${name || '('}" is not allowed in CSS values. Use rgb(), hsl() or #colours`,
      );
    if (!/^\s*\d+(\.\d+)?%?\s*,\s*\d+(\.\d+)?%?\s*,\s*\d+(\.\d+)?%?\s*$/.test(args))
      throw new CssError(`${name}() needs three numbers, for example ${name}(20, 30, 40)`);
    return ` ${PLACEHOLDER} `;
  });
  if (/[()]/.test(rest)) throw new CssError(`The brackets in "${property}" do not match`);

  if (/(^|[\s,])-[\d.]/.test(rest)) throw new CssError('Negative values are not allowed');
  for (const hex of rest.match(/#[^\s,]*/g) ?? [])
    if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex))
      throw new CssError(`"${short(hex)}" is not a colour. Use #rgb or #rrggbb`);

  // Values that come from the page or the browser instead of the CSS (security review H1).
  const words = rest.toLowerCase();
  for (const keyword of CSS_WIDE_KEYWORDS)
    if (hasWord(words, keyword)) throw new CssError(`"${keyword}" is not allowed in CSS values`);
  for (const colour of SYSTEM_COLOURS)
    if (hasWord(words, colour))
      throw new CssError(
        property === 'font-family'
          ? `"${colour}" is a system colour name: put the font name in quotes`
          : `"${colour}" is a system colour and is not allowed. ${COLOUR_HELP}`,
      );

  if (property === 'font-size') checkFontSize(value);
  if (property !== 'font-family')
    checkProperty(
      property,
      value,
      words
        .split(/[\s,]+/)
        .map((token) => token.trim())
        .filter(Boolean),
    );
  return value.replace(/\s+/g, ' ');
}

// --- Contrast between text and background colours (security review H1) ---

interface RuleColours {
  selectors: string;
  targets: string[];
  color: Rgb | null;
  background: Rgb | null;
}

const showColour = (colour: Rgb) =>
  `#${colour.map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;

/**
 * A text colour must stand out from its background: the background set on the same rule, and
 * the nearest background set on the element it styles or on its parents (any rule, `:hover`
 * included). A background the CSS does not set (the page's own) cannot be known here.
 */
function contrastErrors(rules: RuleColours[]): string[] {
  const backgroundsOf = (target: string) =>
    rules
      .filter((rule) => rule.background && rule.targets.includes(target))
      .map((rule) => rule.background!);
  const errors: string[] = [];
  for (const rule of rules) {
    if (!rule.color) continue;
    const against: Rgb[] = rule.background ? [rule.background] : [];
    for (const target of rule.targets)
      for (const level of [target, ...(PARENTS[target] ?? [])]) {
        const found = backgroundsOf(level);
        if (found.length === 0) continue;
        against.push(...found);
        break;
      }
    for (const background of against) {
      const ratio = contrastRatio(rule.color, background);
      if (ratio < NATIVE_CSS_MIN_CONTRAST) {
        errors.push(
          `The text colour ${showColour(rule.color)} of "${short(rule.selectors)}" is too close to the background ${showColour(background)} (contrast ${ratio.toFixed(1)}:1, at least ${String(NATIVE_CSS_MIN_CONTRAST)}:1 is needed)`,
        );
        break;
      }
    }
  }
  return errors;
}

/**
 * Checks and re-writes a native unit's CSS. Returns the clean CSS, or the errors (then nothing is
 * kept: CSS is accepted as a whole or not at all).
 */
export function sanitiseNativeCss(input: string): NativeCssResult {
  const errors: string[] = [];
  const add = (message: string) => {
    if (!errors.includes(message) && errors.length < MAX_ERRORS) errors.push(message);
  };
  const refuse = (message: string): NativeCssResult => ({ css: '', errors: [message] });

  if (typeof input !== 'string') return refuse('Enter CSS as text');
  if (input.length > NATIVE_UNIT_RULES.cssMax)
    return refuse(`Use at most ${NATIVE_UNIT_RULES.cssMax.toLocaleString('en-IN')} characters`);
  // Whole-text checks first: these characters can hide or escape anything that follows.
  if (/[^\t\n\r\x20-\x7e]/.test(input))
    return refuse('Use plain ASCII characters only (no emoji, other scripts or invisible ones)');
  if (input.includes('\\')) return refuse('Backslashes (\\ escapes) are not allowed');
  if (input.includes('/*') || input.includes('*/')) return refuse('Comments are not allowed');
  if (input.includes('@')) return refuse('At-rules such as @import or @media are not allowed');
  if (/[<>]/.test(input)) return refuse('"<" and ">" are not allowed');

  const rules: string[] = [];
  const colours: RuleColours[] = [];
  let declarations = 0;
  let at = 0;
  while (at < input.length) {
    const start = at;
    const open = input.indexOf('{', at);
    const close = input.indexOf('}', at);
    if (open === -1) {
      if (input.slice(at).trim()) add(`"${short(input.slice(at))}" is not inside a rule { … }`);
      break;
    }
    if (close !== -1 && close < open) {
      add('There is a "}" without its "{"');
      break;
    }
    const end = input.indexOf('}', open + 1);
    if (end === -1) {
      add('A rule is missing its closing "}"');
      break;
    }
    const body = input.slice(open + 1, end);
    at = end + 1;
    if (body.includes('{')) {
      add('Rules cannot be nested');
      continue;
    }
    if (rules.length >= MAX_RULES) {
      add(`Use at most ${String(MAX_RULES)} rules`);
      break;
    }
    let selectors: Selectors;
    try {
      selectors = parseSelectors(input.slice(start, open));
    } catch (error) {
      if (error instanceof CssError) add(error.message);
      else throw error;
      continue;
    }
    const kept: string[] = [];
    const ruleColours: RuleColours = {
      selectors: selectors.text,
      targets: selectors.targets,
      color: null,
      background: null,
    };
    for (const declaration of body.split(';')) {
      if (!declaration.trim()) continue;
      declarations += 1;
      if (declarations > MAX_DECLARATIONS) {
        add(`Use at most ${String(MAX_DECLARATIONS)} declarations`);
        break;
      }
      try {
        const colon = declaration.indexOf(':');
        if (colon === -1)
          throw new CssError(`"${short(declaration)}" is not a "property: value" pair`);
        const property = declaration.slice(0, colon).trim().toLowerCase();
        if (!PROPERTIES.has(property))
          throw new CssError(`The property "${short(property)}" is not allowed`);
        if (property === 'object-fit' && !selectors.imageOnly)
          throw new CssError('"object-fit" works only on .adsp-img');
        const value = checkValue(property, declaration.slice(colon + 1));
        // The last one wins, as in the browser.
        if (property === 'color') ruleColours.color = parseColour(value);
        if (property === 'background-color') ruleColours.background = parseColour(value);
        kept.push(`${property}:${value}`);
      } catch (error) {
        if (error instanceof CssError) add(error.message);
        else throw error;
      }
    }
    if (kept.length > 0) rules.push(`${selectors.text}{${kept.join(';')}}`);
    colours.push(ruleColours);
  }
  if (errors.length === 0) for (const message of contrastErrors(colours)) add(message);
  if (errors.length > 0) return { css: '', errors };
  return { css: rules.join('\n'), errors: [] };
}
