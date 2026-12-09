import { percentOf } from './math';
import { paise, type Paise } from './units';

export interface GstInput {
  taxablePaise: Paise;
  rateBps: number;
  supplierStateGstCode: string;
  /** Unknown customer state is treated as inter-state (IGST). */
  customerStateGstCode?: string | undefined;
}

export interface GstBreakdown {
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
  totalTaxPaise: Paise;
  grandTotalPaise: Paise;
  type: 'intra' | 'inter';
}

/**
 * GST on a taxable amount. Same state: CGST = round(tax / 2), SGST = tax − CGST.
 * Other or unknown state: IGST = tax. Tax = round(taxable × rate), half up.
 */
export function calculateGst(input: GstInput): GstBreakdown {
  const tax = percentOf(input.taxablePaise, input.rateBps, 'round');
  const intra =
    input.customerStateGstCode !== undefined &&
    input.customerStateGstCode === input.supplierStateGstCode;
  if (intra) {
    const cgst = Math.floor(tax / 2) + (tax % 2);
    return {
      taxablePaise: input.taxablePaise,
      cgstPaise: paise(cgst),
      sgstPaise: paise(tax - cgst),
      igstPaise: paise(0),
      totalTaxPaise: tax,
      grandTotalPaise: paise(input.taxablePaise + tax),
      type: 'intra',
    };
  }
  return {
    taxablePaise: input.taxablePaise,
    cgstPaise: paise(0),
    sgstPaise: paise(0),
    igstPaise: tax,
    totalTaxPaise: tax,
    grandTotalPaise: paise(input.taxablePaise + tax),
    type: 'inter',
  };
}

/** Amount to charge for a wallet top-up: credit + GST (e.g. ₹1,000 at 18% → ₹1,180). */
export function topupWithGst(creditPaise: Paise, rateBps: number): Paise {
  return paise(creditPaise + percentOf(creditPaise, rateBps, 'round'));
}
