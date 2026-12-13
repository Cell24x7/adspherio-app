/**
 * A hand-written VAST 4.2 / 3.0 structure check for the API tests (plan 14 V18).
 *
 * The IAB XSDs are not copied into this repository: their LICENSE file (IAB Tech Lab,
 * github.com/InteractiveAdvertisingBureau/vast) is only a warranty disclaimer and grants no right
 * to copy or share them, so the plan's fallback is used. This file encodes the parts of
 * `vast_4.2.xsd` and `vast3_draft.xsd` our answers use: element order and counts, required
 * attributes, the enumerations and patterns, and the value types (URI, time, integer). The writer's
 * output was also checked against both XSDs with xmllint by hand (see the batch report).
 *
 * `parseXml` is a small strict parser: well-formed XML only (one root, matching tags, quoted
 * attributes, the five named entities and numeric references, no characters XML cannot hold).
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

// eslint-disable-next-line no-control-regex -- finding characters XML cannot hold
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/;
const NAME = /^[A-Za-z_][\w.-]*/;

function decodeEntities(value: string, where: string): string {
  return value.replace(/&([^;]*);?/g, (match, body: string) => {
    if (!match.endsWith(';')) throw new Error(`bare & in ${where}`);
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (named[body] !== undefined) return named[body];
    if (/^#\d+$/.test(body)) return String.fromCodePoint(Number(body.slice(1)));
    if (/^#x[\da-f]+$/i.test(body)) return String.fromCodePoint(parseInt(body.slice(2), 16));
    throw new Error(`unknown entity &${body}; in ${where}`);
  });
}

/** Parses a whole document; throws on anything that is not well-formed. */
export function parseXml(xml: string): XmlNode {
  if (INVALID_XML_CHARS.test(xml)) throw new Error('character XML cannot hold');
  let pos = 0;
  const declaration = /^<\?xml version="1\.0" encoding="UTF-8"\?>\s*/.exec(xml);
  if (declaration) pos = declaration[0].length;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  while (pos < xml.length) {
    if (xml.startsWith('<![CDATA[', pos)) {
      const end = xml.indexOf(']]>', pos);
      if (end < 0 || stack.length === 0) throw new Error('bad CDATA');
      stack.at(-1)!.text += xml.slice(pos + 9, end);
      pos = end + 3;
    } else if (xml.startsWith('</', pos)) {
      const end = xml.indexOf('>', pos);
      const name = xml.slice(pos + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new Error(`unexpected </${name}>`);
      pos = end + 1;
    } else if (xml.startsWith('<!', pos) || xml.startsWith('<?', pos)) {
      throw new Error('comments, doctypes and processing instructions are not expected');
    } else if (xml[pos] === '<') {
      pos += 1;
      const name = NAME.exec(xml.slice(pos))?.[0];
      if (!name) throw new Error('bad element name');
      pos += name.length;
      const node: XmlNode = { name, attrs: {}, children: [], text: '' };
      for (;;) {
        const space = /^\s*/.exec(xml.slice(pos))![0];
        pos += space.length;
        if (xml.startsWith('/>', pos) || xml[pos] === '>') break;
        if (!space) throw new Error(`no space before an attribute of <${name}>`);
        const attr = /^([A-Za-z_:][\w.:-]*)="([^"<]*)"/.exec(xml.slice(pos));
        if (!attr) throw new Error(`bad attribute in <${name}>`);
        if (attr[1]! in node.attrs) throw new Error(`repeated attribute ${attr[1]!}`);
        node.attrs[attr[1]!] = decodeEntities(attr[2]!, `@${attr[1]!}`);
        pos += attr[0].length;
      }
      const selfClosing = xml.startsWith('/>', pos);
      pos += selfClosing ? 2 : 1;
      if (stack.length > 0) stack.at(-1)!.children.push(node);
      else if (root) throw new Error('more than one root element');
      else root = node;
      if (!selfClosing) stack.push(node);
    } else {
      const end = xml.indexOf('<', pos);
      const raw = xml.slice(pos, end < 0 ? xml.length : end);
      if (raw.includes('>') && raw.includes(']]>')) throw new Error(']]> in text');
      if (stack.length === 0) {
        if (raw.trim()) throw new Error('text outside the root');
      } else stack.at(-1)!.text += decodeEntities(raw, stack.at(-1)!.name);
      pos += raw.length;
    }
  }
  if (stack.length > 0 || !root) throw new Error('unclosed element');
  return root;
}

// ---------------------------------------------------------------------------------------------

type Value = 'empty' | 'string' | 'uri' | 'time' | 'integer';
interface AttrRule {
  required?: boolean;
  pattern?: RegExp;
}
interface ElementRule {
  attrs?: Record<string, AttrRule>;
  /** Child elements in order: [name, min, max]. */
  sequence?: [string, number, number][];
  /** Exactly one of these children (VAST 3 Creative). */
  choice?: string[];
  value: Value;
}

const INT = /^-?\d+$/;
const BOOL = /^(true|false|1|0)$/;
const OFFSET = /^(\d{2}:[0-5]\d:[0-5]\d(\.\d\d\d)?|1?\d?\d(\.?\d)*%)$/;
const TIME = /^\d{2}:[0-5]\d:[0-5]\d(\.\d+)?$/;
const N = Number.POSITIVE_INFINITY;
const oneOf = (...words: string[]) => new RegExp(`^(${words.join('|')})$`);

const EVENTS_42 = oneOf(
  'mute',
  'unmute',
  'pause',
  'resume',
  'rewind',
  'skip',
  'playerExpand',
  'playerCollapse',
  'loaded',
  'start',
  'firstQuartile',
  'midpoint',
  'thirdQuartile',
  'complete',
  'progress',
  'closeLinear',
  'creativeView',
  'acceptInvitation',
  'adExpand',
  'adCollapse',
  'minimize',
  'close',
  'overlayViewDuration',
  'otherAdInteraction',
  'interactiveStart',
);
const EVENTS_30 = oneOf(
  'creativeView',
  'start',
  'firstQuartile',
  'midpoint',
  'thirdQuartile',
  'complete',
  'mute',
  'unmute',
  'pause',
  'rewind',
  'resume',
  'fullscreen',
  'exitFullscreen',
  'expand',
  'collapse',
  'acceptInvitation',
  'close',
  'skip',
  'progress',
  'acceptInvitationLinear',
  'closeLinear',
);

const mediaFileAttrs = (v4: boolean): Record<string, AttrRule> => ({
  id: {},
  delivery: { required: true, pattern: oneOf('streaming', 'progressive') },
  type: { required: true },
  width: { required: true, pattern: INT },
  height: { required: true, pattern: INT },
  codec: {},
  bitrate: { pattern: INT },
  minBitrate: { pattern: INT },
  maxBitrate: { pattern: INT },
  scalable: { pattern: BOOL },
  maintainAspectRatio: { pattern: BOOL },
  apiFramework: {},
  ...(v4 ? { fileSize: { pattern: INT }, mediaType: {} } : {}),
});

const SHARED: Record<string, ElementRule> = {
  AdSystem: { attrs: { version: {} }, value: 'string' },
  AdTitle: { value: 'string' },
  Advertiser: { value: 'string' },
  Error: { value: 'uri' },
  Impression: { attrs: { id: {} }, value: 'uri' },
  Creatives: { sequence: [['Creative', 1, N]], value: 'empty' },
  Duration: { value: 'time' },
  ClickThrough: { attrs: { id: {} }, value: 'uri' },
  ClickTracking: { attrs: { id: {} }, value: 'uri' },
};

const VAST_42: Record<string, ElementRule> = {
  ...SHARED,
  VAST: {
    attrs: {
      version: { required: true, pattern: /^4\.2$/ },
      xmlns: { required: true, pattern: /^http:\/\/www\.iab\.com\/VAST$/ },
    },
    sequence: [['Ad', 0, N]],
    value: 'empty',
  },
  Ad: {
    attrs: {
      id: {},
      sequence: { pattern: INT },
      adType: { pattern: oneOf('video', 'audio', 'hybrid') },
    },
    sequence: [['InLine', 1, 1]],
    value: 'empty',
  },
  InLine: {
    sequence: [
      ['AdSystem', 1, 1],
      ['Error', 0, N],
      ['Extensions', 0, 1],
      ['Impression', 1, N],
      ['Pricing', 0, 1],
      ['ViewableImpression', 0, 1],
      ['AdServingId', 1, 1],
      ['AdTitle', 1, 1],
      ['AdVerifications', 0, 1],
      ['Advertiser', 0, 1],
      ['Category', 0, N],
      ['Creatives', 1, 1],
      ['Description', 0, 1],
      ['Expires', 0, 1],
      ['Survey', 0, 1],
    ],
    value: 'empty',
  },
  ViewableImpression: {
    attrs: { id: {} },
    sequence: [
      ['Viewable', 0, N],
      ['NotViewable', 0, N],
      ['ViewUndetermined', 0, N],
    ],
    value: 'empty',
  },
  Viewable: { value: 'uri' },
  AdServingId: { value: 'string' },
  Creative: {
    attrs: { id: {}, adId: {}, sequence: { pattern: INT }, apiFramework: {} },
    sequence: [
      ['CompanionAds', 0, 1],
      ['CreativeExtensions', 0, 1],
      ['Linear', 0, 1],
      ['NonLinearAds', 0, 1],
      ['UniversalAdId', 1, N],
    ],
    value: 'empty',
  },
  UniversalAdId: { attrs: { idRegistry: { required: true } }, value: 'string' },
  Linear: {
    attrs: { skipoffset: { pattern: OFFSET } },
    sequence: [
      ['Icons', 0, 1],
      ['TrackingEvents', 0, 1],
      ['AdParameters', 0, 1],
      ['Duration', 1, 1],
      ['MediaFiles', 1, 1],
      ['VideoClicks', 0, 1],
    ],
    value: 'empty',
  },
  TrackingEvents: { sequence: [['Tracking', 0, N]], value: 'empty' },
  Tracking: {
    attrs: { event: { required: true, pattern: EVENTS_42 }, offset: { pattern: OFFSET } },
    value: 'uri',
  },
  MediaFiles: {
    sequence: [
      ['ClosedCaptionFiles', 0, 1],
      ['MediaFile', 1, N],
      ['Mezzanine', 0, N],
      ['InteractiveCreativeFile', 0, N],
    ],
    value: 'empty',
  },
  MediaFile: { attrs: mediaFileAttrs(true), value: 'uri' },
  VideoClicks: {
    sequence: [
      ['ClickTracking', 0, N],
      ['ClickThrough', 0, 1],
      ['CustomClick', 0, N],
    ],
    value: 'empty',
  },
};

const VAST_30: Record<string, ElementRule> = {
  ...SHARED,
  VAST: {
    attrs: { version: { required: true, pattern: /^3\.0$/ } },
    sequence: [['Ad', 0, N]],
    value: 'empty',
  },
  Ad: {
    attrs: { id: {}, sequence: { pattern: INT } },
    sequence: [['InLine', 1, 1]],
    value: 'empty',
  },
  InLine: {
    sequence: [
      ['AdSystem', 1, 1],
      ['AdTitle', 1, 1],
      ['Description', 0, 1],
      ['Advertiser', 0, 1],
      ['Pricing', 0, 1],
      ['Survey', 0, 1],
      ['Error', 0, 1],
      ['Impression', 1, N],
      ['Creatives', 1, 1],
      ['Extensions', 0, 1],
    ],
    value: 'empty',
  },
  Creative: {
    attrs: { id: {}, sequence: { pattern: INT }, AdID: {} },
    choice: ['Linear', 'CompanionAds', 'NonLinearAds'],
    value: 'empty',
  },
  Linear: {
    attrs: { skipoffset: { pattern: OFFSET } },
    sequence: [
      ['Icons', 0, 1],
      ['CreativeExtensions', 0, 1],
      ['Duration', 1, 1],
      ['TrackingEvents', 0, 1],
      ['AdParameters', 0, 1],
      ['VideoClicks', 0, 1],
      ['MediaFiles', 0, 1],
    ],
    value: 'empty',
  },
  TrackingEvents: { sequence: [['Tracking', 0, N]], value: 'empty' },
  Tracking: {
    attrs: { event: { required: true, pattern: EVENTS_30 }, offset: { pattern: OFFSET } },
    value: 'uri',
  },
  MediaFiles: { sequence: [['MediaFile', 1, N]], value: 'empty' },
  MediaFile: { attrs: mediaFileAttrs(false), value: 'uri' },
  VideoClicks: {
    sequence: [
      ['ClickThrough', 0, 1],
      ['ClickTracking', 0, N],
      ['CustomClick', 0, N],
    ],
    value: 'empty',
  },
};

/**
 * An absolute http(s) URL. VAST macros in square brackets (`[ERRORCODE]`) are allowed, as the IAB
 * spec writes them (the XSD's `xs:anyURI` check of libxml2 refuses the brackets).
 */
function isUri(value: string): boolean {
  const withoutMacros = value.replace(/\[[A-Z_]+\]/g, 'MACRO');
  if (/\s/.test(withoutMacros)) return false;
  try {
    const url = new URL(withoutMacros);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function checkValue(node: XmlNode, value: Value, path: string, problems: string[]): void {
  const text = node.text;
  if (value === 'empty') {
    if (text.trim()) problems.push(`${path}: text not allowed`);
  } else if (value === 'uri') {
    if (!isUri(text.trim())) problems.push(`${path}: not a URL: ${text}`);
  } else if (value === 'time') {
    if (!TIME.test(text.trim())) problems.push(`${path}: not a time: ${text}`);
  } else if (value === 'integer') {
    if (!INT.test(text.trim())) problems.push(`${path}: not an integer`);
  }
}

function checkNode(
  node: XmlNode,
  rules: Record<string, ElementRule>,
  path: string,
  problems: string[],
): void {
  const rule = rules[node.name];
  if (!rule) {
    problems.push(`${path}: element not expected by this check`);
    return;
  }
  const allowed = rule.attrs ?? {};
  for (const name of Object.keys(node.attrs))
    if (!(name in allowed)) problems.push(`${path}: attribute ${name} not allowed`);
  for (const [name, attr] of Object.entries(allowed)) {
    const value = node.attrs[name];
    if (value === undefined) {
      if (attr.required) problems.push(`${path}: attribute ${name} missing`);
    } else if (attr.pattern && !attr.pattern.test(value))
      problems.push(`${path}: attribute ${name}="${value}" not valid`);
  }
  checkValue(node, rule.value, path, problems);

  const names = node.children.map((child) => child.name);
  if (rule.choice) {
    if (names.length !== 1 || !rule.choice.includes(names[0]!))
      problems.push(`${path}: needs exactly one of ${rule.choice.join(', ')}`);
  } else {
    // Walk the sequence: each step takes min..max children of its name, in order.
    let index = 0;
    for (const [name, min, max] of rule.sequence ?? []) {
      let count = 0;
      while (names[index] === name) {
        count += 1;
        index += 1;
      }
      if (count < min) problems.push(`${path}: needs ${name} (at least ${String(min)})`);
      if (count > max) problems.push(`${path}: too many ${name}`);
    }
    if (index < names.length)
      problems.push(`${path}: ${names[index]!} is out of order or not allowed`);
  }
  node.children.forEach((child, position) =>
    checkNode(child, rules, `${path}/${child.name}[${String(position)}]`, problems),
  );
}

/** Problems with a VAST document (empty = it passes); throws when it is not well-formed. */
export function vastProblems(xml: string, version: '4.2' | '3.0'): string[] {
  const root = parseXml(xml);
  const problems: string[] = [];
  if (root.name !== 'VAST') return ['the root is not VAST'];
  checkNode(root, version === '4.2' ? VAST_42 : VAST_30, '/VAST', problems);
  return problems;
}

/** Child elements by name, anywhere under `node`. */
export function findAll(node: XmlNode, name: string): XmlNode[] {
  return node.children.flatMap((child) => [
    ...(child.name === name ? [child] : []),
    ...findAll(child, name),
  ]);
}
