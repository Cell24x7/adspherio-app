import { describe, expect, it } from 'vitest';

import {
  amountInWords,
  bidToMicrosPerEvent,
  calculateGst,
  cpmBidToMicrosPerImpression,
  formatINR,
  formatINRCompact,
  micros,
  microsToPaiseWithCarry,
  paise,
  paiseToMicros,
  percentOf,
  rupeesToPaise,
  splitRevenue,
  topupWithGst,
  type Micros,
} from '../src/money';

/** Small deterministic random generator so tests are repeatable. */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s / 2_147_483_648;
  };
}

describe('units', () => {
  it('accept safe integers and reject others', () => {
    expect(paise(100)).toBe(100);
    expect(micros(15_000)).toBe(15_000);
    expect(() => paise(1.5)).toThrow(RangeError);
    expect(() => micros(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
});

describe('rupeesToPaise', () => {
  it.each([
    ['1,234.5', 123_450],
    ['₹ 1234.50', 123_450],
    ['1,00,000', 10_000_000],
    ['0.1', 10],
    ['0.05', 5],
    ['15', 1_500],
    ['15.', 1_500],
    [' 7 ', 700],
  ])('parses %s', (input, expected) => {
    expect(rupeesToPaise(input)).toEqual({ ok: true, paise: expected });
  });

  it.each([
    ['10.005', 'At most 2 decimal places are allowed'],
    ['-5', 'Amount cannot be negative'],
    ['', 'Amount is required'],
    ['₹ ', 'Amount is required'],
    ['12abc', 'Invalid amount'],
    ['1.2.3', 'Invalid amount'],
    ['999999999999999999', 'Amount is too large'],
  ])('rejects %s', (input, error) => {
    expect(rupeesToPaise(input)).toEqual({ ok: false, error });
  });
});

describe('conversions', () => {
  it('converts exactly', () => {
    expect(paiseToMicros(paise(1))).toBe(10_000);
    expect(cpmBidToMicrosPerImpression(paise(1_500))).toBe(15_000); // ₹15 CPM = 1.5 paise
    expect(bidToMicrosPerEvent(paise(200))).toBe(2_000_000); // ₹2 CPC
  });

  it('floors to paise and carries the rest', () => {
    expect(microsToPaiseWithCarry(micros(25_000))).toEqual({ paise: 2, carryMicros: 5_000 });
    expect(microsToPaiseWithCarry(micros(9_999))).toEqual({ paise: 0, carryMicros: 9_999 });
    expect(() => microsToPaiseWithCarry(micros(-1))).toThrow(RangeError);
  });

  it('1,000 impressions at ₹15 CPM debit exactly ₹15.00 across any batch split', () => {
    const perImpression = cpmBidToMicrosPerImpression(paise(1_500));
    const random = rng(42);
    for (let run = 0; run < 50; run++) {
      let remaining = 1_000;
      let carry = 0;
      let debited = 0;
      while (remaining > 0) {
        const batch = Math.min(remaining, 1 + Math.floor(random() * 137));
        remaining -= batch;
        const result = microsToPaiseWithCarry(micros(carry + batch * perImpression));
        debited += result.paise;
        carry = result.carryMicros;
      }
      expect(debited).toBe(1_500);
      expect(carry).toBe(0);
    }
  });
});

describe('splitRevenue', () => {
  it('publisher + platform always equals the charge (10,000 random cases)', () => {
    const random = rng(7);
    for (let i = 0; i < 10_000; i++) {
      const charge = Math.floor(random() * 50_000_000_000) as Micros;
      const bps = Math.floor(random() * 10_001);
      const { publisherMicros, platformMicros } = splitRevenue(charge, bps);
      expect(publisherMicros + platformMicros).toBe(charge);
      expect(publisherMicros).toBeGreaterThanOrEqual(0);
      expect(platformMicros).toBeGreaterThanOrEqual(0);
    }
  });

  it('30% commission on 15,000 micros', () => {
    expect(splitRevenue(micros(15_000), 3_000)).toEqual({
      publisherMicros: 10_500,
      platformMicros: 4_500,
    });
    expect(splitRevenue(micros(1), 3_000)).toEqual({ publisherMicros: 0, platformMicros: 1 });
  });

  it('uses BigInt for huge charges without losing precision', () => {
    const charge = micros(Number.MAX_SAFE_INTEGER);
    const { publisherMicros, platformMicros } = splitRevenue(charge, 3_000);
    expect(BigInt(publisherMicros)).toBe((BigInt(charge) * 7_000n) / 10_000n);
    expect(publisherMicros + platformMicros).toBe(charge);
  });

  it('rejects bad input', () => {
    expect(() => splitRevenue(micros(10), 10_001)).toThrow(RangeError);
    expect(() => splitRevenue(micros(10), 1.5)).toThrow(RangeError);
    expect(() => splitRevenue(micros(-1), 100)).toThrow(RangeError);
  });
});

describe('percentOf', () => {
  it('rounds as asked', () => {
    expect(percentOf(paise(1_005), 1_800, 'floor')).toBe(180); // 180.9
    expect(percentOf(paise(1_005), 1_800, 'round')).toBe(181);
    expect(percentOf(paise(1_005), 1_800, 'ceil')).toBe(181);
    expect(percentOf(paise(1_000), 1_800, 'ceil')).toBe(180); // exact, no rounding up
    expect(percentOf(paise(25), 1_000, 'round')).toBe(3); // 2.5 → half up
    expect(percentOf(paise(24), 1_000, 'round')).toBe(2);
  });

  it('rejects bad input', () => {
    expect(() => percentOf(paise(-1), 100, 'floor')).toThrow(RangeError);
    expect(() => percentOf(paise(1), -1, 'floor')).toThrow(RangeError);
  });
});

describe('GST', () => {
  it('₹1,000 top-up at 18% costs ₹1,180', () => {
    expect(topupWithGst(paise(100_000), 1_800)).toBe(118_000);
  });

  it('same state splits into CGST + SGST', () => {
    const gst = calculateGst({
      taxablePaise: paise(100_000),
      rateBps: 1_800,
      supplierStateGstCode: '27',
      customerStateGstCode: '27',
    });
    expect(gst).toEqual({
      taxablePaise: 100_000,
      cgstPaise: 9_000,
      sgstPaise: 9_000,
      igstPaise: 0,
      totalTaxPaise: 18_000,
      grandTotalPaise: 118_000,
      type: 'intra',
    });
  });

  it('odd tax amount still adds up', () => {
    const gst = calculateGst({
      taxablePaise: paise(1_005), // tax 180.9 → 181
      rateBps: 1_800,
      supplierStateGstCode: '27',
      customerStateGstCode: '27',
    });
    expect(gst.totalTaxPaise).toBe(181);
    expect(gst.cgstPaise + gst.sgstPaise).toBe(181);
    expect(gst.cgstPaise).toBe(91);
    expect(gst.sgstPaise).toBe(90);
  });

  it('other state uses IGST', () => {
    const gst = calculateGst({
      taxablePaise: paise(100_000),
      rateBps: 1_800,
      supplierStateGstCode: '27',
      customerStateGstCode: '07',
    });
    expect(gst.type).toBe('inter');
    expect(gst.igstPaise).toBe(18_000);
    expect(gst.cgstPaise + gst.sgstPaise).toBe(0);
  });

  it('unknown customer state uses IGST', () => {
    const gst = calculateGst({
      taxablePaise: paise(100_000),
      rateBps: 1_800,
      supplierStateGstCode: '27',
    });
    expect(gst.type).toBe('inter');
    expect(gst.igstPaise).toBe(18_000);
  });
});

describe('formatting', () => {
  it('formats INR with Indian grouping', () => {
    expect(formatINR(paise(12_345_650))).toBe('₹1,23,456.50');
    expect(formatINR(paise(118_000))).toBe('₹1,180.00');
    expect(formatINR(paise(118_099), { showPaise: false })).toBe('₹1,180');
    expect(formatINR(paise(0))).toBe('₹0.00');
  });

  it('formats compact INR', () => {
    expect(formatINRCompact(paise(95_000))).toBe('₹950');
    expect(formatINRCompact(paise(120_000))).toBe('₹1.2 K');
    expect(formatINRCompact(paise(34_000_000))).toBe('₹3.4 L');
    expect(formatINRCompact(paise(5_600_000_000))).toBe('₹5.6 Cr');
    expect(formatINRCompact(-120_000 as never)).toBe('-₹1.2 K');
  });

  it.each([
    [0, 'Rupees Zero Only'],
    [100, 'Rupees One Only'],
    [9_900, 'Rupees Ninety Nine Only'],
    [10_000, 'Rupees One Hundred Only'],
    [10_100, 'Rupees One Hundred One Only'],
    [100_000, 'Rupees One Thousand Only'],
    [118_050, 'Rupees One Thousand One Hundred Eighty and Fifty Paise Only'],
    [10_000_000, 'Rupees One Lakh Only'],
    [1_000_000_000, 'Rupees One Crore Only'],
    [
      123_456_789,
      'Rupees Twelve Lakh Thirty Four Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only',
    ],
    [120_000_000_000, 'Rupees One Hundred Twenty Crore Only'],
    [50, 'Fifty Paise Only'],
    [2_000, 'Rupees Twenty Only'],
  ])('amountInWords(%i)', (value, words) => {
    expect(amountInWords(paise(value))).toBe(words);
  });

  it('amountInWords rejects negatives', () => {
    expect(() => amountInWords(-1 as never)).toThrow(RangeError);
  });
});
