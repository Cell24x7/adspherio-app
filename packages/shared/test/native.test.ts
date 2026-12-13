/** Native ads in shared code (NAT-01, NAT-02; plan 14 N2, N3, N7, N8). */
import { describe, expect, it } from 'vitest';

import {
  NATIVE_CTAS,
  NATIVE_CSS_PROPERTIES,
  adRequestSchema,
  adUnitRequestSchema,
  nativeCtaLabel,
  nativeUnitConfigSchema,
  sanitiseNativeCss,
} from '../src';

const ok = (css: string) => {
  const result = sanitiseNativeCss(css);
  expect(result.errors).toEqual([]);
  return result.css;
};
const refused = (css: string) => {
  const result = sanitiseNativeCss(css);
  expect(result.css).toBe('');
  expect(result.errors.length).toBeGreaterThan(0);
  return result.errors.join(' | ');
};

describe('sanitiseNativeCss: what is kept (N8)', () => {
  it('keeps allowed rules and writes them out again, normalised', () => {
    expect(
      ok(`
        .adsp-card  {  border : 1px  solid #e2e8f0 ; border-radius: 8px; padding: 12px 16px; }
        .adsp-title { color: #0B1F3A; font-family: "Noto Serif", Georgia, serif; font-size: 18px }
        .adsp-card:hover .adsp-title, .adsp-cta:hover { text-decoration: underline }
        .adsp-unit .adsp-img { object-fit: cover; border-radius: 4px }
      `),
    ).toBe(
      [
        '.adsp-card{border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px}',
        '.adsp-title{color:#0B1F3A;font-family:"Noto Serif", Georgia, serif;font-size:18px}',
        '.adsp-card:hover .adsp-title,.adsp-cta:hover{text-decoration:underline}',
        '.adsp-unit .adsp-img{object-fit:cover;border-radius:4px}',
      ].join('\n'),
    );
  });

  it('accepts every listed property with a plain value', () => {
    const value: Record<string, string> = {
      'font-size': '14px',
      'object-fit': 'cover',
      'font-family': 'Georgia, serif',
      'font-weight': '700',
      'font-style': 'italic',
      'text-transform': 'uppercase',
      'text-align': 'left',
      'text-decoration': 'none',
      color: 'hsl(210, 40%, 20%)',
      'background-color': '#ffffff',
      'border-color': 'navy',
      'border-style': 'solid',
      'letter-spacing': '1px',
      'line-height': '1.4',
    };
    for (const property of NATIVE_CSS_PROPERTIES) {
      const selector = property === 'object-fit' ? '.adsp-img' : '.adsp-card';
      expect(ok(`${selector}{${property}:${value[property] ?? '2px'}}`)).toContain(`${property}:`);
    }
  });

  it('drops !important, empty declarations and empty rules', () => {
    expect(ok('.adsp-title{color:#fff !important;;}.adsp-body{}')).toBe('.adsp-title{color:#fff}');
    expect(ok('.adsp-cta{color:#fff! IMPORTANT}')).toBe('.adsp-cta{color:#fff}');
    expect(ok('   ')).toBe('');
  });

  it('is stable: sanitising its own output changes nothing', () => {
    const once = ok('.adsp-card{ padding : 8px ; color: rgb( 1 , 2 , 3 ) }');
    expect(ok(once)).toBe(once);
  });

  it('accepts font sizes of 10px, 0.75em and 75% and a few keywords', () => {
    for (const size of ['10px', '0.75em', '1rem', '75%', 'small', 'large'])
      expect(ok(`.adsp-body{font-size:${size}}`)).toBe(`.adsp-body{font-size:${size}}`);
  });
});

describe('sanitiseNativeCss: what is refused (N8)', () => {
  it('refuses breaking out of a rule with } or ;', () => {
    expect(refused('.adsp-card{color:red}} body{display:none}')).toMatch(/without its/);
    expect(refused('.adsp-card{color:red;} } .x{}')).toMatch(/without its/);
    expect(refused('.adsp-card{color:red; }; body{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-card{color:red')).toMatch(/closing/);
    expect(refused('.adsp-card{color:{red}}')).toMatch(/nested/);
    expect(refused('color:red')).toMatch(/not inside a rule/);
    expect(refused('.adsp-card;body{color:red}')).toMatch(/not allowed/);
  });

  it('refuses comments, at-rules and escapes, including unicode escapes', () => {
    expect(refused('/* hi */ .adsp-card{color:red}')).toMatch(/Comments/);
    expect(refused('.adsp-card{color:red/**/}')).toMatch(/Comments/);
    expect(refused('@import "https://evil.example/x.css";')).toMatch(/At-rules/);
    expect(refused('@media (min-width:1px){.adsp-card{color:red}}')).toMatch(/At-rules/);
    expect(refused('.adsp-card{background-color:u\\72l(x)}')).toMatch(/Backslashes/);
    expect(refused('.adsp-card{color:\\0072ed}')).toMatch(/Backslashes/);
    expect(refused('.adsp-\\6c abel{color:red}')).toMatch(/Backslashes/);
  });

  it('refuses url(), expression(), var(), attr(), image-set() and other functions', () => {
    expect(refused('.adsp-card{background-color:url(https://evil.example/a.png)}')).toMatch(
      /"url" is not allowed/,
    );
    expect(refused('.adsp-card{color:expression(alert(1))}')).toMatch(/"expression"/);
    expect(refused('.adsp-card{color:var(--x)}')).toMatch(/"var"/);
    expect(refused('.adsp-card{color:attr(title)}')).toMatch(/"attr"/);
    expect(refused('.adsp-card{border:image-set("a.png" 1x)}')).toMatch(/image-set/);
    expect(refused('.adsp-card{padding:calc(1px + 2px)}')).toMatch(/"calc"/);
    expect(refused('.adsp-card{color:rgba(0, 0, 0, 0)}')).toMatch(/not allowed/);
    expect(refused('.adsp-card{color:rgb(0, 0, 0, 0)}')).toMatch(/three numbers/);
    expect(refused('.adsp-card{color:URL(x)}')).toMatch(/"url"/);
    expect(refused('.adsp-card{color:(red)}')).toMatch(/not allowed/);
  });

  it('refuses the label, *, ids, tags, attribute selectors and other pseudo-classes', () => {
    expect(refused('.adsp-label{display:none}')).toMatch(/label/);
    expect(refused('.adsp-card .adsp-label{color:#fff}')).toMatch(/label/);
    expect(refused('.adsp-label:hover{color:#fff}')).toMatch(/label/);
    expect(refused('*{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-card *{color:red}')).toMatch(/not allowed/);
    expect(refused('#x{color:red}')).toMatch(/not allowed/);
    expect(refused('a{color:red}')).toMatch(/not allowed/);
    expect(refused('[class*=label]{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-card[title]{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-card::before{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-body:hover{color:red}')).toMatch(/:hover/);
    expect(refused('.adsp-card:not(.x){color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-card > .adsp-title{color:red}')).toMatch(/"<" and ">"/);
    expect(refused('.adsp-card + .adsp-card{color:red}')).toMatch(/not allowed/);
    expect(refused('.adsp-unit .adsp-card .adsp-title .adsp-cta{color:red}')).toMatch(/too long/);
    expect(refused(',.adsp-card{color:red}')).toMatch(/missing/);
  });

  it('refuses properties that hide, move or replace content', () => {
    for (const declaration of [
      'display:none',
      'visibility:hidden',
      'opacity:0',
      'position:absolute',
      'content:"x"',
      'width:0',
      'height:0',
      'overflow:hidden',
      'z-index:9',
      'clip-path:circle(0)',
      'transform:scale(0)',
      'background:url(x)',
      'background-image:none',
      'filter:blur(9px)',
      'font:0 a',
      'text-indent:100px',
      '--x:1',
    ])
      expect(refused(`.adsp-card{${declaration}}`)).toMatch(/not allowed/);
    expect(refused('.adsp-card{object-fit:cover}')).toMatch(/only on .adsp-img/);
  });

  it('refuses font sizes below 10px and hidden text colours', () => {
    for (const size of ['9px', '0', '0px', '9.99px', '0.5em', '50%', 'x-small', 'xx-small', '1vw'])
      expect(refused(`.adsp-title{font-size:${size}}`)).toMatch(/font size/);
    expect(refused('.adsp-card{color:transparent}')).toMatch(/real colour/);
    expect(refused('.adsp-card{color:currentColor}')).toMatch(/real colour/);
    expect(refused('.adsp-card{color:#0000}')).toMatch(/not a colour/);
    expect(refused('.adsp-card{color:#00000000}')).toMatch(/not a colour/);
    expect(refused('.adsp-card{margin:-20px}')).toMatch(/Negative/);
    expect(refused('.adsp-card{letter-spacing:0 -5px}')).toMatch(/Negative/);
  });

  it('refuses characters outside the allow-list and non-ASCII look-alikes', () => {
    expect(refused('.adsp-card{color:red}</style><script>alert(1)</script>')).toMatch(/"<"/);
    expect(refused('.adsp-card{font-family:"a;b"}')).toMatch(/quote|not allowed|closed/);
    expect(refused('.adsp-card{font-family:"Arial}')).toMatch(/quote|without/);
    expect(refused('.adsp-card{color:"red"}')).toMatch(/Quotes/);
    expect(refused('.adsp-card{color:red&blue}')).toMatch(/characters/);
    expect(refused('.adsp-card{color:ｕｒｌ(x)}')).toMatch(/ASCII/);
    expect(refused('.adsp-card{color:red​}')).toMatch(/ASCII/);
    expect(refused('.adsp-card{color:red\u0000}')).toMatch(/ASCII/);
    expect(refused(`.adsp-card{color:red}${' '.repeat(2_001)}`)).toMatch(/2,000/);
  });

  it('refuses everything when any part is wrong, and lists up to 5 problems', () => {
    const result = sanitiseNativeCss(
      '.adsp-card{color:red;display:none}.adsp-title{opacity:0;position:fixed;content:"";z-index:1;top:0}',
    );
    expect(result.css).toBe('');
    expect(result.errors).toHaveLength(5);
  });
});

describe('sanitiseNativeCss: the label and covering cards (security review H1, M1)', () => {
  it('refuses white-on-white and other unreadable text, on the rule or the nearest background', () => {
    // The review's attack: the label inherited the card colour, the card text vanished too.
    expect(refused('.adsp-card{color:#fff;background-color:#fff}')).toMatch(
      /too close to the background #ffffff \(contrast 1\.0:1/,
    );
    expect(refused('.adsp-card{color:#fafafa;background-color:white}')).toMatch(/too close/);
    expect(refused('.adsp-card{background-color:#000}.adsp-title{color:rgb(20, 20, 20)}')).toMatch(
      /too close/,
    );
    expect(refused('.adsp-unit{background-color:navy}.adsp-body{color:#000033}')).toMatch(
      /too close/,
    );
    expect(refused('.adsp-card:hover{background-color:#eee}.adsp-title{color:#fff}')).toMatch(
      /too close/,
    );
    expect(refused('.adsp-card{color:hsl(0, 0%, 100%);background-color:#fff}')).toMatch(
      /too close/,
    );
    // Readable pairs, and a nearer background that hides a farther one.
    ok('.adsp-card{color:#fff;background-color:#0B1F3A}');
    ok('.adsp-card{color:#5f6368;background-color:#fff}');
    ok('.adsp-unit{background-color:#fff}.adsp-card{background-color:#000}.adsp-title{color:#fff}');
    ok('.adsp-cta{color:#fff;background-color:#c2410c}.adsp-card{background-color:#fff}');
    // The brand orange with white text is 2.6:1: refused.
    expect(refused('.adsp-cta{color:#fff;background-color:#ff7a1a}')).toMatch(/2.6:1/);
    ok('.adsp-card{background-color:transparent;color:#333}');
  });

  it('refuses colours it cannot read, CSS-wide keywords and system colours in every value', () => {
    expect(refused('.adsp-card{color:rebeccapurple}')).toMatch(/not a colour/);
    expect(refused('.adsp-card{background-color:papayawhip}')).toMatch(/not a colour/);
    expect(refused('.adsp-card{color:constructor}')).toMatch(/not a colour/);
    expect(refused('.adsp-card{border:1px solid hotpink}')).toMatch(/not a colour/);
    for (const keyword of ['inherit', 'initial', 'unset', 'revert', 'revert-layer'])
      for (const property of ['color', 'font-family', 'padding', 'text-transform'])
        expect(refused(`.adsp-card{${property}:${keyword}}`)).toMatch(/is not allowed/);
    for (const colour of ['Canvas', 'CanvasText', 'ButtonFace', 'Highlight', 'WindowText'])
      expect(refused(`.adsp-card{color:${colour}}`)).toMatch(/system colour/);
    expect(refused('.adsp-card{border:1px solid GrayText}')).toMatch(/system colour/);
    expect(refused('.adsp-card{font-family:Mark, serif}')).toMatch(/in quotes/);
    ok('.adsp-card{font-family:"Mark Pro", serif}');
    ok('.adsp-card{color:INDIGO;border-color:#ccc navy}');
  });

  it('allows text-decoration none or underline only', () => {
    ok('.adsp-title{text-decoration:none}.adsp-cta:hover{text-decoration:underline}');
    for (const value of ['line-through 30px #fff', 'line-through', 'overline', 'underline wavy'])
      expect(refused(`.adsp-card{text-decoration:${value}}`)).toMatch(/none or underline/);
  });

  it('has no box-shadow, and caps spacing, borders and letter-spacing', () => {
    expect(NATIVE_CSS_PROPERTIES).not.toContain('box-shadow');
    expect(refused('.adsp-card{box-shadow:0 0 0 400px #fff}')).toMatch(/not allowed/);
    ok(
      '.adsp-card{padding:48px;margin:0 auto 48px;border:8px solid #ccc;border-width:thin 8px;gap:48px;letter-spacing:4px}',
    );
    ok('.adsp-title{letter-spacing:0.25em}');
    for (const declaration of [
      'padding:49px',
      'padding-left:400px',
      'padding:3em',
      'padding:10%',
      'margin:0 0 100px',
      'margin-top:5vh',
      'gap:64px',
      'border:9px solid #000',
      'border-top:thick solid #000 20px',
      'border-width:12px',
      'letter-spacing:5px',
      'letter-spacing:1em',
      'border-style:solid hidden-ish',
    ])
      expect(refused(`.adsp-card{${declaration}}`)).toMatch(/at most|border style/);
  });
});

describe('native ad request (N2, N3)', () => {
  const base = {
    format: 'native',
    name: 'Festive offer',
    landingUrl: 'https://shop.example/offer',
    categorySlug: 'shopping',
    policyAccepted: true,
    native: {
      headline: '  Festive   sale on  silk sarees ',
      body: 'Up to 40% off,\n free delivery across India.',
      brandName: 'Shree Fashion',
      ctaKey: 'shop_now',
      imageKey: 'creatives/images/2026/12/a.jpg',
      logoKey: 'creatives/images/2026/12/b.png',
    },
  };

  it('trims and collapses spaces, and counts characters, not bytes', () => {
    const parsed = adRequestSchema.parse(base);
    expect(parsed.format === 'native' && parsed.native.headline).toBe(
      'Festive sale on silk sarees',
    );
    expect(parsed.format === 'native' && parsed.native.body).toBe(
      'Up to 40% off, free delivery across India.',
    );
    // 50 Devanagari characters fit; 51 do not.
    const hindi = (count: number) => ({
      ...base,
      native: { ...base.native, headline: 'क'.repeat(count) },
    });
    expect(adRequestSchema.safeParse(hindi(50)).success).toBe(true);
    expect(adRequestSchema.safeParse(hindi(51)).success).toBe(false);
    // Emoji count as one character each.
    const emoji = { ...base, native: { ...base.native, brandName: '🪔'.repeat(25) } };
    expect(adRequestSchema.safeParse(emoji).success).toBe(true);
  });

  it('refuses <, >, control and zero-width characters, and bad lengths', () => {
    const bad = (field: string, value: string) =>
      adRequestSchema.safeParse({ ...base, native: { ...base.native, [field]: value } }).success;
    expect(bad('headline', '<b>Sale</b>')).toBe(false);
    expect(bad('headline', 'Sale ​ today')).toBe(false);
    expect(bad('body', 'Right‮to left')).toBe(false);
    expect(bad('brandName', 'Shree\u0007')).toBe(false);
    // Joiners stay: Hindi spellings (क्‍ष) and emoji sequences need them.
    expect(bad('headline', 'क्\u200dष offer')).toBe(true);
    expect(bad('headline', 'Family \u{1F468}\u200d\u{1F469}\u200d\u{1F467} sale')).toBe(true);
    expect(bad('body', 'Hindi \u200c text')).toBe(true);
    expect(bad('headline', 'x')).toBe(false);
    expect(bad('headline', 'x'.repeat(51))).toBe(false);
    expect(bad('body', 'x'.repeat(121))).toBe(false);
    expect(bad('brandName', 'x'.repeat(26))).toBe(false);
    expect(bad('ctaKey', 'call_now')).toBe(false);
    expect(bad('imageKey', 'creatives/images/a b.png')).toBe(false);
  });

  it('needs the image and the logo; the square image is optional; no alt text', () => {
    const { logoKey: _logo, ...noLogo } = base.native;
    expect(adRequestSchema.safeParse({ ...base, native: noLogo }).success).toBe(false);
    expect(
      adRequestSchema.safeParse({
        ...base,
        native: { ...base.native, squareImageKey: 'creatives/images/2026/12/c.webp' },
      }).success,
    ).toBe(true);
    expect(adRequestSchema.safeParse({ ...base, altText: 'x' }).success).toBe(false);
  });

  it('has 11 buttons and no "Call now"', () => {
    expect(NATIVE_CTAS).toHaveLength(11);
    expect(NATIVE_CTAS.map((cta) => cta.label)).not.toContain('Call now');
    expect(nativeCtaLabel('book_now')).toBe('Book now');
    expect(nativeCtaLabel('nope')).toBe('Learn more');
  });
});

describe('native unit settings (N7)', () => {
  const unit = { name: 'Feed', format: 'native', placement: 'in_content' };

  it('fills in the count and the label, and stores the clean CSS', () => {
    expect(nativeUnitConfigSchema.parse({ layout: 'in_feed' })).toEqual({
      layout: 'in_feed',
      count: 1,
      label: 'sponsored',
      title: null,
      css: null,
    });
    expect(nativeUnitConfigSchema.parse({ layout: 'content_recommendation' }).count).toBe(4);
    expect(
      nativeUnitConfigSchema.parse({
        layout: 'side_card',
        label: 'ad',
        css: '.adsp-card { padding: 4px }',
      }),
    ).toMatchObject({ label: 'ad', css: '.adsp-card{padding:4px}' });
  });

  it('gives the sanitiser errors on the css field', () => {
    const result = nativeUnitConfigSchema.safeParse({
      layout: 'in_feed',
      css: '.adsp-label{display:none}',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ['css'] });
    expect(result.error?.issues[0]?.message).toMatch(/label/);
  });

  it('checks count, title, and that only native units have settings', () => {
    expect(nativeUnitConfigSchema.safeParse({ layout: 'in_feed', count: 5 }).success).toBe(false);
    expect(nativeUnitConfigSchema.safeParse({ layout: 'in_feed', count: 0 }).success).toBe(false);
    expect(nativeUnitConfigSchema.safeParse({ layout: 'grid' }).success).toBe(false);
    expect(
      nativeUnitConfigSchema.safeParse({ layout: 'in_feed', title: 'x'.repeat(41) }).success,
    ).toBe(false);
    expect(
      nativeUnitConfigSchema.safeParse({ layout: 'in_feed', title: '<b>Hi</b>' }).success,
    ).toBe(false);
    expect(adUnitRequestSchema.safeParse(unit).success).toBe(false);
    expect(adUnitRequestSchema.safeParse({ ...unit, native: { layout: 'in_feed' } }).success).toBe(
      true,
    );
    expect(
      adUnitRequestSchema.safeParse({ ...unit, native: { layout: 'in_feed' }, sizes: ['300x250'] })
        .success,
    ).toBe(false);
    expect(
      adUnitRequestSchema.safeParse({
        ...unit,
        format: 'banner',
        sizes: ['300x250'],
        native: { layout: 'in_feed' },
      }).success,
    ).toBe(false);
  });

  it('accepts its own output again (the web form sends parsed values)', () => {
    for (const input of [
      { ...unit, native: { layout: 'in_feed' } },
      { ...unit, native: { layout: 'content_recommendation', title: 'You may like' } },
      { ...unit, format: 'video', video: { placement: 'outstream' } },
      { ...unit, format: 'video', video: { placement: 'instream' } },
      { ...unit, format: 'video', video: { placement: 'instream', skipAfterSeconds: null } },
    ]) {
      const once = adUnitRequestSchema.parse(input);
      const twice = adUnitRequestSchema.safeParse(once);
      expect(twice.success, JSON.stringify(input)).toBe(true);
      expect(twice.data).toEqual(once);
    }
    // Outstream units still refuse in-stream values.
    expect(
      adUnitRequestSchema.safeParse({
        ...unit,
        format: 'video',
        video: { placement: 'outstream', position: 'pre_roll' },
      }).success,
    ).toBe(false);
  });
});
