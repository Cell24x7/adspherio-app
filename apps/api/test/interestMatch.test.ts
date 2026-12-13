/**
 * Page topics → interests (INT-01, plan 14 I3, I4, I5, I10): the dictionary, the matcher, which
 * interests a page has, and the page cache key. Pure functions: no database or Redis.
 */
import { CATEGORY_INTERESTS, CATEGORY_SEED, INTERESTS, isInterestSlug } from '@adspherio/shared';
import { describe, expect, it } from 'vitest';

import { INTEREST_KEYWORDS } from '@/modules/interests/keywords';
import { dictionaryKeys, matchInterests, normalise, tokenise } from '@/modules/interests/match';
import { cleanPageAddress, pageCacheKey } from '@/modules/interests/pageCache';
import { eventInterest, resolveInterests } from '@/modules/interests/resolve';

describe('interest list and category map', () => {
  it('has the 25 interests of the plan, each with a Hindi name', () => {
    expect(INTERESTS).toHaveLength(25);
    expect(new Set(INTERESTS.map((interest) => interest.slug)).size).toBe(25);
    for (const interest of INTERESTS) expect(interest.hindiName).toMatch(/[ऀ-ॿ]/);
  });

  it('maps every seeded category except other and the sensitive ones to a real interest', () => {
    for (const category of CATEGORY_SEED) {
      const interest = CATEGORY_INTERESTS[category.slug];
      if (category.slug === 'other') expect(interest).toBeUndefined();
      else if (category.slug === 'health-medicine') expect(interest).toBe('health-fitness');
      else if (category.sensitive) expect(interest).toBeUndefined();
      else expect(isInterestSlug(interest)).toBe(true);
    }
    expect(CATEGORY_INTERESTS['kids-family']).toBe('parenting');
    expect(CATEGORY_INTERESTS['movies-tv']).toBe('entertainment');
    expect(CATEGORY_INTERESTS.games).toBe('gaming');
  });
});

describe('keyword dictionary', () => {
  it('has 30–80 entries per interest, each one or two words, in English, Hindi and Hinglish', () => {
    let devanagari = 0;
    for (const { slug } of INTERESTS) {
      const entries = INTEREST_KEYWORDS[slug];
      expect(entries.length, slug).toBeGreaterThanOrEqual(30);
      expect(entries.length, slug).toBeLessThanOrEqual(80);
      const keys = entries.map((entry) => tokenise(entry).join(' '));
      expect(new Set(keys).size, `${slug} has a repeated entry`).toBe(keys.length);
      for (const entry of entries) {
        const words = tokenise(entry).length;
        expect(words, `${slug}: "${entry}"`).toBeGreaterThanOrEqual(1);
        expect(words, `${slug}: "${entry}"`).toBeLessThanOrEqual(2);
      }
      const hindi = entries.filter((entry) => /[ऀ-ॿ]/.test(entry)).length;
      expect(hindi, `${slug} needs Hindi entries`).toBeGreaterThanOrEqual(5);
      devanagari += hindi;
    }
    expect(devanagari).toBeGreaterThan(300);
  });

  it('never lists an ambiguous word on its own, only in two-word phrases', () => {
    const keys = dictionaryKeys();
    for (const word of [
      'match',
      'khel',
      'game',
      'dal',
      'sona',
      'share',
      'stock',
      'plot',
      'flat',
      'serial',
      'band',
      'space',
      'galaxy',
      'cat',
      'result',
      'interview',
      'style',
      'offer',
      'tablet',
      'chip',
      'course',
      'career',
      'kia',
      normalise('खेल'),
      normalise('गेम'),
    ])
      expect(keys.has(word), word).toBe(false);
    expect(keys.get('cricket match')).toEqual(['sports']);
    expect(keys.get('khel samachar')).toEqual(['sports']);
    expect(keys.get(normalise('खेल समाचार'))).toEqual(['sports']);
    expect(keys.get('video game')).toEqual(['gaming']);
  });
});

describe('matchInterests', () => {
  it('matches an English cricket article to sports', () => {
    expect(
      matchInterests({
        title: 'India beat Australia by 6 wickets in the Adelaide Test',
        description:
          "Virat Kohli's unbeaten century and Bumrah's five-wicket haul sealed the series opener.",
        keywords: 'cricket, india vs australia, test match, live score',
      })[0],
    ).toBe('sports');
  });

  it('matches a paneer recipe to food', () => {
    expect(
      matchInterests({
        title: 'Paneer Butter Masala Recipe (Restaurant Style)',
        description: 'Learn how to make creamy paneer butter masala at home with simple steps.',
        keywords: 'paneer, recipe, curry, dinner',
      }),
    ).toEqual(['food']);
  });

  it('matches a Hindi cricket headline to sports', () => {
    expect(
      matchInterests({ title: 'क्रिकेट: भारत ने ऑस्ट्रेलिया को 6 विकेट से हराया, कोहली का शतक' })[0],
    ).toBe('sports');
    expect(matchInterests({ title: 'IPL 2026: आज का मैच कौन जीतेगा?' })).toEqual(['sports']);
  });

  it('understands Hinglish and the common Hindi spelling variants', () => {
    expect(matchInterests({ title: 'Aloo paratha banane ka tarika, swadisht nashta' })).toEqual([
      'food',
    ]);
    expect(matchInterests({ title: 'Sarkari naukri 2026: bharti ki puri jankari' })).toEqual([
      'jobs',
    ]);
    // With and without the nukta, with chandrabindu or anusvara.
    expect(matchInterests({ title: 'फ़ैशन के नए रंग' })).toEqual(['fashion']);
    expect(matchInterests({ title: 'फैशन के नए रंग' })).toEqual(['fashion']);
    expect(matchInterests({ title: 'गेहूँ की बुवाई' })).toEqual(['agriculture']);
    expect(matchInterests({ title: 'गेहूं की बुवाई' })).toEqual(['agriculture']);
  });

  it('counts ambiguous romanised words only inside a phrase', () => {
    expect(matchInterests({ title: 'Aaj ka khel' })).toEqual([]);
    expect(matchInterests({ title: 'Ek perfect match kaise dhoondein' })).toEqual([]);
    expect(matchInterests({ title: 'Cricket match ka haal' })).toEqual(['sports']);
    expect(matchInterests({ title: 'Khel samachar: aaj ki badi khabrein' })).toContain('sports');
  });

  it('finds English plurals from the singular', () => {
    expect(matchInterests({ title: 'Wickets tumble at Chepauk' })).toEqual(['sports']);
    expect(matchInterests({ title: 'Summer dresses under 999' })).toEqual(['fashion']);
  });

  it('weighs the title 3, keywords 2 and description 1, and needs a score of 3', () => {
    // One description hit (1) or one keyword (2) is not enough; two keywords (4) are.
    expect(matchInterests({ description: 'A note about cricket.' })).toEqual([]);
    expect(matchInterests({ keywords: 'cricket' })).toEqual([]);
    expect(matchInterests({ keywords: 'cricket, wicket' })).toEqual(['sports']);
    expect(matchInterests({ keywords: 'cricket', description: 'Live score' })).toEqual(['sports']);
    expect(matchInterests({ description: 'cricket wicket and the stadium' })).toEqual(['sports']);
    // The same word twice in one field counts once.
    expect(matchInterests({ description: 'cricket cricket cricket' })).toEqual([]);
  });

  it('keeps the best three, highest score first', () => {
    const matched = matchInterests({
      title: 'Cricket, biryani, Bollywood, smartphone and yoga',
      keywords: 'cricket, wicket',
    });
    expect(matched).toHaveLength(3);
    expect(matched[0]).toBe('sports');
  });

  it('matches random text to nothing', () => {
    expect(
      matchInterests({
        title: 'Lorem ipsum dolor sit amet',
        description: 'Consectetur adipiscing elit, sed do eiusmod tempor.',
        keywords: 'alpha, beta, gamma',
      }),
    ).toEqual([]);
    expect(matchInterests({})).toEqual([]);
  });
});

describe('resolveInterests (I4) and the event interest (I10)', () => {
  const base = {
    unitInterests: [],
    siteInterests: [],
    primaryCategory: 'news',
    secondaryCategory: 'food',
    pageMatches: [],
  } as const;

  it('unit list beats site list beats the automatic match', () => {
    expect(
      resolveInterests({
        ...base,
        unitInterests: ['travel'],
        siteInterests: ['music'],
        pageMatches: ['sports'],
      }),
    ).toEqual({ interests: ['travel'], primary: 'travel', source: 'unit' });
    expect(
      resolveInterests({ ...base, siteInterests: ['music', 'gaming'], pageMatches: ['sports'] }),
    ).toEqual({ interests: ['music', 'gaming'], primary: 'music', source: 'site' });
    expect(resolveInterests({ ...base, pageMatches: ['sports'] })).toEqual({
      interests: ['sports', 'news', 'food'],
      primary: 'sports',
      source: 'page',
    });
  });

  it('adds the category interests to the page matches, at most 5, without repeats', () => {
    expect(
      resolveInterests({
        ...base,
        pageMatches: ['sports', 'food', 'technology'],
        secondaryCategory: 'travel',
        primaryCategory: 'games',
      }).interests,
    ).toEqual(['sports', 'food', 'technology', 'gaming', 'travel']);
    expect(
      resolveInterests({
        ...base,
        pageMatches: ['sports', 'food', 'technology'],
        primaryCategory: 'finance',
        secondaryCategory: 'travel',
      }).interests,
    ).toHaveLength(5);
  });

  it('primary is the first page match, else the primary category, else none', () => {
    expect(resolveInterests({ ...base, pageMatches: ['food'] }).primary).toBe('food');
    expect(resolveInterests(base).primary).toBe('news');
    expect(
      resolveInterests({ ...base, primaryCategory: 'other', secondaryCategory: null }),
    ).toEqual({ interests: [], primary: 'none', source: 'page' });
    // A sensitive category gives no interest.
    expect(
      resolveInterests({ ...base, primaryCategory: 'gambling', secondaryCategory: null }),
    ).toMatchObject({ interests: [], primary: 'none' });
  });

  it('the event interest is the first campaign interest the page has, else the primary', () => {
    const page = resolveInterests({ ...base, pageMatches: ['sports'] });
    expect(eventInterest(['travel', 'food'], page)).toBe('food');
    expect(eventInterest(['travel'], page)).toBe('sports');
    expect(eventInterest([], page)).toBe('sports');
    expect(
      eventInterest(
        [],
        resolveInterests({ ...base, primaryCategory: 'other', secondaryCategory: null }),
      ),
    ).toBe('none');
  });
});

describe('page cache key (I5, S5)', () => {
  const site = '65a000000000000000000001';

  it('cleans the host and path: no www, case, query, hash or trailing slash', () => {
    expect(cleanPageAddress('https://WWW.News.Example/Cricket/Today/?utm=1#top')).toBe(
      'news.example/Cricket/Today',
    );
    const key = pageCacheKey(site, 'https://news.example/cricket/today');
    expect(key).toMatch(/^int:pg:65a000000000000000000001:[a-f0-9]{64}$/);
    for (const same of [
      'https://www.news.example/cricket/today/',
      'http://NEWS.example/cricket/today?ref=home',
      'https://news.example./cricket/today#comments',
    ])
      expect(pageCacheKey(site, same)).toBe(key);
    expect(pageCacheKey(site, 'https://news.example/cricket/Today')).not.toBe(key);
    expect(pageCacheKey('65a000000000000000000002', 'https://news.example/cricket/today')).not.toBe(
      key,
    );
    // The key holds a hash, never the address.
    expect(key).not.toContain('cricket');
  });

  it('has no key without an http(s) address', () => {
    expect(pageCacheKey(site, undefined)).toBeNull();
    expect(pageCacheKey(site, 'not a url')).toBeNull();
    expect(pageCacheKey(site, 'javascript:alert(1)')).toBeNull();
    expect(cleanPageAddress('https://news.example/')).toBe('news.example');
  });
});
