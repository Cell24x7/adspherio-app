import { INDIAN_STATES } from '@adspherio/shared';

import type { Migration } from '@/db/migrator';

/** ISO 3166-1 alpha-2 codes (all 249 assigned). Names come from Intl.DisplayNames (English). */
export const ISO_COUNTRY_CODES = `
AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS
BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE
EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC
LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA
NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO
TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`
  .trim()
  .split(/\s+/);

/** Country rows with English names. */
export function countryRows(): { code: string; name: string }[] {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'code' });
  return ISO_COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code }));
}

/**
 * Geo master data, first part (GEO-01): every country and the Indian states and UTs with their
 * GST codes. Cities and pincodes are imported by the GEO-01 scripts.
 */
export const seedGeo: Migration = {
  name: '20261207-003-seed-geo',
  async up({ db }) {
    const now = new Date();
    await db.collection('geoCountries').bulkWrite(
      countryRows().map(({ code, name }) => ({
        updateOne: {
          filter: { code },
          update: {
            $setOnInsert: {
              code,
              name,
              nameLower: name.toLowerCase(),
              active: true,
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
        },
      })),
    );
    await db.collection('geoStates').bulkWrite(
      INDIAN_STATES.map((state) => ({
        updateOne: {
          filter: { countryCode: 'IN', code: state.code },
          update: {
            $setOnInsert: {
              countryCode: 'IN',
              code: state.code,
              name: state.name,
              nameLower: state.name.toLowerCase(),
              type: state.type,
              gstCode: state.gstCode,
              active: true,
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
        },
      })),
    );
  },
  async down({ db }) {
    await db
      .collection('geoStates')
      .deleteMany({ countryCode: 'IN', code: { $in: INDIAN_STATES.map((s) => s.code) } });
    await db.collection('geoCountries').deleteMany({ code: { $in: ISO_COUNTRY_CODES } });
  },
};
