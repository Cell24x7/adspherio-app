/**
 * CSS overrides of a native ad unit (NAT-02, plan 14 N8). The publisher's CSS is **parsed with a
 * strict allow-list and written out again**; it is never filtered with a regex and passed on.
 * Only the re-serialised output is stored and sent to the tag, which puts it inside the unit's
 * shadow root (N11), so it can never reach the publisher's page, and adds the label rule after it
 * (N12).
 *
 * What is accepted:
 * - plain rule blocks `selector, selector { property: value; … }`; no comments, no at-rules, no
 *   nesting, printable ASCII only, no `\` escapes (so no unicode escapes either), no `<` or `>`
 * - selectors: up to 3 of the allowed classes joined by spaces (descendant), each optionally
 *   with `:hover` on card, title and button; never `.adsp-label`, `*`, ids, tags or attributes
 * - properties: the fixed list below; `object-fit` only on `.adsp-img`
 * - values: letters, digits, spaces and `# % . , ( ) ' " -`; functions only `rgb()` and `hsl()`
 *   with three numbers; colours `#rgb` or `#rrggbb`; no negative numbers; quotes only around
 *   font names; `!important` is dropped; font sizes of at least 10px (0.75em, 75%)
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

/** Properties a publisher may set. Nothing that hides, moves or replaces content. */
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
  'box-shadow',
  'object-fit',
] as const;

export const NATIVE_CSS_MIN_FONT_PX = 10;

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

class CssError extends Error {}

const short = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};

/** One selector list → its normalised text. Throws CssError. */
function parseSelectors(text: string): { text: string; imageOnly: boolean } {
  const list = text.split(',').map((item) => item.trim().replace(/\s+/g, ' '));
  let imageOnly = true;
  for (const selector of list) {
    if (!selector) throw new CssError('A selector is missing before "{" or after ","');
    const parts = selector.split(' ');
    if (parts.length > MAX_SELECTOR_PARTS)
      throw new CssError(`The selector "${short(selector)}" is too long (at most 3 classes)`);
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
    }
    if (parts[parts.length - 1] !== '.adsp-img') imageOnly = false;
  }
  return { text: list.join(','), imageOnly };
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

/** One value → its normalised text. Throws CssError. */
function checkValue(property: string, raw: string): string {
  const value = raw.replace(/!\s*important\s*$/i, '').trim();
  if (!value) throw new CssError(`"${property}" has no value`);
  if (value.length > MAX_VALUE_LENGTH) throw new CssError(`The value of "${property}" is too long`);
  const lower = value.toLowerCase();
  for (const word of BLOCKED_WORDS)
    if (new RegExp(`(^|[^a-z-])${word}([^a-z-]|$)`).test(lower))
      throw new CssError(`"${word}" is not allowed in CSS values`);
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
    return 'x';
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
    return 'x';
  });
  if (/[()]/.test(rest)) throw new CssError(`The brackets in "${property}" do not match`);

  if (/(^|[\s,])-[\d.]/.test(rest)) throw new CssError('Negative values are not allowed');
  for (const hex of rest.match(/#[^\s,]*/g) ?? [])
    if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex))
      throw new CssError(`"${short(hex)}" is not a colour. Use #rgb or #rrggbb`);
  if (property === 'color' && /(^|[^a-z-])(transparent|currentcolor)([^a-z-]|$)/.test(lower))
    throw new CssError('The text colour must be a real colour');
  if (property === 'font-size') checkFontSize(value);
  return value.replace(/\s+/g, ' ');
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
    let selectors: { text: string; imageOnly: boolean };
    try {
      selectors = parseSelectors(input.slice(start, open));
    } catch (error) {
      if (error instanceof CssError) add(error.message);
      else throw error;
      continue;
    }
    const kept: string[] = [];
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
        kept.push(`${property}:${checkValue(property, declaration.slice(colon + 1))}`);
      } catch (error) {
        if (error instanceof CssError) add(error.message);
        else throw error;
      }
    }
    if (kept.length > 0) rules.push(`${selectors.text}{${kept.join(';')}}`);
  }
  if (errors.length > 0) return { css: '', errors };
  return { css: rules.join('\n'), errors: [] };
}
