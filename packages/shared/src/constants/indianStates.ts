/**
 * Indian states and union territories with their GST state codes.
 *
 * VERIFY: check this list against the official GST portal state code list before using it
 * on invoices. Old codes 25 (Daman & Diu, merged into 26 in 2020) and 28 (old Andhra Pradesh)
 * are intentionally not included. Codes 97 (Other Territory) and 99 (Centre Jurisdiction) are
 * not states and are not included.
 *
 * `code` is a short internal abbreviation used in our data; it is not used for tax.
 */
export interface IndianState {
  readonly code: string;
  readonly gstCode: string;
  readonly name: string;
  readonly type: 'state' | 'ut';
}

export const INDIAN_STATES = [
  { code: 'JK', gstCode: '01', name: 'Jammu and Kashmir', type: 'ut' },
  { code: 'HP', gstCode: '02', name: 'Himachal Pradesh', type: 'state' },
  { code: 'PB', gstCode: '03', name: 'Punjab', type: 'state' },
  { code: 'CH', gstCode: '04', name: 'Chandigarh', type: 'ut' },
  { code: 'UK', gstCode: '05', name: 'Uttarakhand', type: 'state' },
  { code: 'HR', gstCode: '06', name: 'Haryana', type: 'state' },
  { code: 'DL', gstCode: '07', name: 'Delhi', type: 'ut' },
  { code: 'RJ', gstCode: '08', name: 'Rajasthan', type: 'state' },
  { code: 'UP', gstCode: '09', name: 'Uttar Pradesh', type: 'state' },
  { code: 'BR', gstCode: '10', name: 'Bihar', type: 'state' },
  { code: 'SK', gstCode: '11', name: 'Sikkim', type: 'state' },
  { code: 'AR', gstCode: '12', name: 'Arunachal Pradesh', type: 'state' },
  { code: 'NL', gstCode: '13', name: 'Nagaland', type: 'state' },
  { code: 'MN', gstCode: '14', name: 'Manipur', type: 'state' },
  { code: 'MZ', gstCode: '15', name: 'Mizoram', type: 'state' },
  { code: 'TR', gstCode: '16', name: 'Tripura', type: 'state' },
  { code: 'ML', gstCode: '17', name: 'Meghalaya', type: 'state' },
  { code: 'AS', gstCode: '18', name: 'Assam', type: 'state' },
  { code: 'WB', gstCode: '19', name: 'West Bengal', type: 'state' },
  { code: 'JH', gstCode: '20', name: 'Jharkhand', type: 'state' },
  { code: 'OD', gstCode: '21', name: 'Odisha', type: 'state' },
  { code: 'CG', gstCode: '22', name: 'Chhattisgarh', type: 'state' },
  { code: 'MP', gstCode: '23', name: 'Madhya Pradesh', type: 'state' },
  { code: 'GJ', gstCode: '24', name: 'Gujarat', type: 'state' },
  { code: 'DH', gstCode: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', type: 'ut' },
  { code: 'MH', gstCode: '27', name: 'Maharashtra', type: 'state' },
  { code: 'KA', gstCode: '29', name: 'Karnataka', type: 'state' },
  { code: 'GA', gstCode: '30', name: 'Goa', type: 'state' },
  { code: 'LD', gstCode: '31', name: 'Lakshadweep', type: 'ut' },
  { code: 'KL', gstCode: '32', name: 'Kerala', type: 'state' },
  { code: 'TN', gstCode: '33', name: 'Tamil Nadu', type: 'state' },
  { code: 'PY', gstCode: '34', name: 'Puducherry', type: 'ut' },
  { code: 'AN', gstCode: '35', name: 'Andaman and Nicobar Islands', type: 'ut' },
  { code: 'TG', gstCode: '36', name: 'Telangana', type: 'state' },
  { code: 'AP', gstCode: '37', name: 'Andhra Pradesh', type: 'state' },
  { code: 'LA', gstCode: '38', name: 'Ladakh', type: 'ut' },
] as const satisfies readonly IndianState[];

const byGstCode = new Map<string, IndianState>(INDIAN_STATES.map((s) => [s.gstCode, s]));
const byCode = new Map<string, IndianState>(INDIAN_STATES.map((s) => [s.code, s]));

/** Finds a state by its two-digit GST code, e.g. '27' → Maharashtra. */
export function stateByGstCode(gstCode: string): IndianState | undefined {
  return byGstCode.get(gstCode);
}

/** Finds a state by its internal short code, e.g. 'MH' → Maharashtra. */
export function stateByCode(code: string): IndianState | undefined {
  return byCode.get(code.toUpperCase());
}

/** True when `gstCode` is the GST code of an Indian state or UT in this list. */
export function isValidGstStateCode(gstCode: string): boolean {
  return byGstCode.has(gstCode);
}
