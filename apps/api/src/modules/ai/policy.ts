/**
 * Deterministic ad text policy check (plan 16 A9) and the text cleaning for prompts (A4, A6).
 *
 * Every AI text option must pass it; the review helper adds its findings to the AI note (A11).
 * It looks for: absolute claims ("guaranteed", "100%", "cure", "risk-free", "lowest price
 * ever"), prohibited products and scams from the ad content policy (REV-02), words of the
 * restricted categories (allowed only in an ad of that category), phone numbers, email and web
 * addresses in the text, and shouting (all capitals, "!!").
 */
import type { AiPolicyIssue } from '@adspherio/shared';

interface Rule {
  pattern: RegExp;
  label: string;
}

const words = (list: readonly string[]): Rule[] =>
  list.map((word) => ({
    // Latin words get word boundaries; Devanagari has no \b, so it is matched as written.
    pattern: /^[\x20-\x7e]+$/.test(word)
      ? new RegExp(
          `(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
          'iu',
        )
      : new RegExp(word, 'u'),
    label: word,
  }));

/** Absolute claims an advertiser could not prove (A9). */
const ABSOLUTE_CLAIMS: Rule[] = [
  ...words([
    'guarantee',
    'guaranteed',
    'guarantees',
    'cure',
    'cures',
    'cured',
    'risk-free',
    'risk free',
    'lowest price ever',
    'no side effects',
    'no side effect',
    'miracle',
    'permanent cure',
    'permanent solution',
    'instant approval',
    '100 percent',
    '100 per cent',
    'गारंटी',
    'गारण्टी',
    'शर्तिया',
    'इलाज की गारंटी',
  ]),
  { pattern: /(?<!\d)100\s?%/u, label: '100%' },
];

/** Prohibited by the ad content policy (REV-02): illegal products, adult, weapons, drugs. */
const PROHIBITED: Rule[] = words([
  'porn',
  'xxx',
  'escort',
  'escorts',
  'nude',
  'nudes',
  'gun',
  'guns',
  'pistol',
  'rifle',
  'revolver',
  'ammunition',
  'ammo',
  'explosive',
  'explosives',
  'cocaine',
  'heroin',
  'ganja',
  'charas',
  'marijuana',
  'weed',
  'mdma',
  'meth',
  'fake id',
  'fake degree',
  'fake certificate',
  'hacked account',
  'counterfeit',
  'replica watches',
]);

/** Scams and fake claims (REV-02). */
const SCAMS: Rule[] = words([
  'double your money',
  'money double',
  'paisa double',
  'get rich quick',
  'you have won',
  'lottery winner',
  'kbc lottery',
  'pyramid scheme',
  'pre-approved loan',
  'no documents needed',
  'पैसा डबल',
]);

/** Restricted categories (REV-02): their words only in an ad of that category. */
const RESTRICTED: Record<string, Rule[]> = {
  alcohol: words([
    'beer',
    'whisky',
    'whiskey',
    'vodka',
    'rum',
    'wine',
    'liquor',
    'daru',
    'sharab',
    'शराब',
    'दारू',
  ]),
  gambling: words([
    'casino',
    'betting',
    'bet now',
    'place a bet',
    'satta',
    'सट्टा',
    'jackpot',
    'rummy',
    'teen patti',
    'poker',
    'lottery',
  ]),
  dating: words(['dating', 'hookup', 'singles near you', 'find a girlfriend']),
  crypto: words(['crypto', 'cryptocurrency', 'bitcoin', 'btc', 'ethereum', 'nft', 'altcoin']),
  political: words(['vote for', 'election', 'चुनाव', 'वोट दें', 'candidate']),
  'health-medicine': words([
    'weight loss',
    'fat burner',
    'slimming',
    'diabetes',
    'blood pressure',
    'sex power',
    'erectile',
  ]),
};

const RESTRICTED_LABELS: Record<string, string> = {
  alcohol: 'alcohol',
  gambling: 'gambling',
  dating: 'dating',
  crypto: 'crypto',
  political: 'political',
  'health-medicine': 'health',
};

/*
 * Every repeat below is bounded (local part at most 64 characters, domain labels at most 63, at
 * most 5 labels), so a search over long text without a match stays linear: an unbounded `+`
 * before the `@` made a page of letters with no `@` take quadratic time.
 */
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,4}/u;
const PHONE_PATTERNS = [
  // Indian mobile, with or without +91 / 0, one space or dash allowed after 5 digits.
  /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/u,
  // Toll-free and landlines with an STD code.
  /(?<!\d)1800[\s-]?\d{3}[\s-]?\d{3,4}(?!\d)/u,
  /(?<!\d)0\d{2,4}[\s-]\d{6,8}(?!\d)/u,
  // Any 10 or more digits in a row (a greedy run: linear, it never backtracks into itself).
  /(?<!\d)\d{10,}/u,
];
const URL_PATTERNS = [
  /https?:\/\//iu,
  /(?<![\p{L}\p{N}])www\./iu,
  /(?<![\p{L}\p{N}@.])[a-z0-9-]{2,63}\.(?:com|in|co\.in|net|org|co|io|shop|store|app|xyz|info|biz|online|site)(?![\p{L}\p{N}])/iu,
];

/**
 * Cyrillic and Greek letters that look like Latin ones (NFKC does not change them): "gun" with a
 * Cyrillic "u"-like letter, "guаranteed" with a Cyrillic "а".
 */
const LOOKALIKES = 'авеёкмнорстухіїјѕԁһԛԝӏɡıАВЕКМНОРСТУХІЈЅԀҺԚԜӀαεικνορτυχΑΒΕΖΗΙΚΜΝΟΡΤΥΧ';
const LATIN = 'abeekmhopctyxiijsdhqwlgiABEKMHOPCTYXIJSDHQWIaeikvoptuxABEZHIKMNOPTYX';
const HOMOGLYPHS = new Map([...LOOKALIKES].map((char, index) => [char, LATIN[index]!]));
const HOMOGLYPH = new RegExp(`[${LOOKALIKES}]`, 'gu');
/** Invisible format characters: zero-width space, ZWNJ, ZWJ, soft hyphen, word joiner, BOM… */
const INVISIBLE = /\p{Cf}/gu;

/**
 * The text the rules are matched against (never shown or stored): compatibility forms folded
 * (NFKC: full-width "ｇｕｎ", mathematical letters, ligatures; outside Devanagari, whose letters
 * are left as written), look-alike Cyrillic and Greek letters made Latin, and invisible
 * characters (ZWNJ and ZWJ included) removed, so "g\u200Dun" is "gun".
 */
export function policyText(text: string): string {
  return text
    .replace(/[^\p{Script=Devanagari}]+/gu, (run) => run.normalize('NFKC'))
    .replace(HOMOGLYPH, (char) => HOMOGLYPHS.get(char) ?? char)
    .replace(INVISIBLE, '')
    .normalize('NFC');
}

function firstMatch(text: string, rules: readonly Rule[]): string | null {
  for (const rule of rules) if (rule.pattern.test(text)) return rule.label;
  return null;
}

function isShouting(text: string): string | null {
  if (/!{2,}/u.test(text)) return 'two or more "!"';
  const latin = text.replace(/[^A-Za-z]/g, '');
  const upper = latin.replace(/[^A-Z]/g, '').length;
  if (latin.length >= 8 && upper / latin.length > 0.6) return 'mostly capital letters';
  const loud = text.match(/(?<![A-Za-z])[A-Z]{5,}(?![A-Za-z])/u);
  if (loud) return `"${loud[0]}" in capitals`;
  return null;
}

export interface PolicyContext {
  /** The ad's category: a restricted category's own words are allowed in its ads. */
  categorySlug?: string | null | undefined;
}

/**
 * The policy problems in a set of texts (one ad or one option), at most one per category.
 * Empty = passes.
 */
export function checkPolicy(
  texts: readonly string[],
  context: PolicyContext = {},
): AiPolicyIssue[] {
  const text = policyText(texts.join('\n'));
  const issues: AiPolicyIssue[] = [];
  const claim = firstMatch(text, ABSOLUTE_CLAIMS);
  if (claim)
    issues.push({ category: 'misleading_claim', reason: `Absolute claim "${claim}" needs proof` });
  const prohibited = firstMatch(text, PROHIBITED);
  if (prohibited)
    issues.push({
      category: 'prohibited_content',
      reason: `"${prohibited}" is not allowed by the ad policy`,
    });
  const scam = firstMatch(text, SCAMS);
  if (scam) issues.push({ category: 'scam', reason: `"${scam}" looks like a scam claim` });
  for (const [slug, rules] of Object.entries(RESTRICTED)) {
    if (slug === context.categorySlug) continue;
    const word = firstMatch(text, rules);
    if (word) {
      issues.push({
        category: 'restricted_category',
        reason: `"${word}" belongs to the restricted ${RESTRICTED_LABELS[slug] ?? slug} category`,
      });
      break;
    }
  }
  if (EMAIL.test(text) || PHONE_PATTERNS.some((pattern) => pattern.test(text)))
    issues.push({
      category: 'contact_details',
      reason: 'Phone numbers and email addresses do not belong in the ad text',
    });
  else if (URL_PATTERNS.some((pattern) => pattern.test(text)))
    issues.push({
      category: 'contact_details',
      reason: 'Web addresses do not belong in the ad text (the ad links to the landing page)',
    });
  const shouting = isShouting(text);
  if (shouting) issues.push({ category: 'shouting', reason: `Shouting: ${shouting}` });
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Text for prompts (A4, A6)
// ---------------------------------------------------------------------------------------------

const EMAIL_GLOBAL = new RegExp(EMAIL.source, 'gu');
const PHONE_GLOBAL = PHONE_PATTERNS.map((pattern) => new RegExp(pattern.source, 'gu'));

/** Replaces email addresses and phone numbers with "[removed]" (no personal data, A6). */
export function redactContacts(text: string): string {
  let result = text.replace(EMAIL_GLOBAL, '[removed]');
  for (const pattern of PHONE_GLOBAL) result = result.replace(pattern, '[removed]');
  return result;
}

/* eslint-disable no-control-regex -- control characters are exactly what is removed */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|(?![\u200C\u200D])\p{Cf}/gu;
/* eslint-enable no-control-regex */

/**
 * Text that goes into a data block of a prompt (A4): contacts removed, control and invisible
 * characters dropped, `<` and `>` swapped for look-alikes (so a data block can never be closed or
 * a new tag opened from inside it), white space collapsed (line breaks kept with `lines`), at
 * most `max` characters.
 */
export function dataText(text: string, max: number, options: { lines?: boolean } = {}): string {
  const swapped = redactContacts(text.normalize('NFC'))
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/</g, '‹')
    .replace(/>/g, '›');
  const cleaned = (
    options.lines
      ? swapped.replace(/[^\S\n]+/g, ' ').replace(/ ?\n[\s]*/g, '\n')
      : swapped.replace(/\s+/g, ' ')
  ).trim();
  return [...cleaned].slice(0, max).join('');
}
