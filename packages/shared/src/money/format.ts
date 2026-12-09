import type { Paise } from './units';

const inrWithPaise = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const inrWhole = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/** Formats paise as rupees with Indian grouping, e.g. 12345650 → '₹1,23,456.50'. */
export function formatINR(value: Paise, options: { showPaise?: boolean } = {}): string {
  const showPaise = options.showPaise ?? true;
  return showPaise ? inrWithPaise.format(value / 100) : inrWhole.format(Math.trunc(value / 100));
}

/** Short Indian format: '₹950', '₹1.2 K', '₹3.4 L', '₹5.6 Cr'. */
export function formatINRCompact(value: Paise): string {
  const rupees = value / 100;
  const sign = rupees < 0 ? '-' : '';
  const abs = Math.abs(rupees);
  const units: Array<[number, string]> = [
    [1_00_00_000, 'Cr'],
    [1_00_000, 'L'],
    [1_000, 'K'],
  ];
  for (const [size, label] of units) {
    if (abs >= size) {
      const scaled = Math.floor((abs / size) * 10) / 10;
      return `${sign}₹${scaled.toString()} ${label}`;
    }
  }
  return `${sign}₹${Math.floor(abs).toString()}`;
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

// Indexes below are always in range (n < 100), so the lookups never return undefined.
function belowHundred(n: number): string {
  if (n < 20) return ONES[n] as string;
  const tens = TENS[Math.floor(n / 10)] as string;
  const ones = ONES[n % 10] as string;
  return ones ? `${tens} ${ones}` : tens;
}

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds) parts.push(`${ONES[hundreds] as string} Hundred`);
  if (rest) parts.push(belowHundred(rest));
  return parts.join(' ');
}

/** Whole number in Indian words (thousand, lakh, crore). 0 → 'Zero'. */
function numberInWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((n % 1_00_000) / 1_000);
  const rest = n % 1_000;
  if (crore) parts.push(`${numberInWords(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

/**
 * Amount in words for invoices, Indian system.
 * 118050 → 'Rupees One Thousand One Hundred Eighty and Fifty Paise Only'; 0 → 'Rupees Zero Only'.
 */
export function amountInWords(value: Paise): string {
  if (value < 0) throw new RangeError('Amount cannot be negative');
  const rupees = Math.floor(value / 100);
  const paiseLeft = value % 100;
  if (rupees === 0 && paiseLeft > 0) return `${belowHundred(paiseLeft)} Paise Only`;
  const words = `Rupees ${numberInWords(rupees)}`;
  return paiseLeft > 0 ? `${words} and ${belowHundred(paiseLeft)} Paise Only` : `${words} Only`;
}
