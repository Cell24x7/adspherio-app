import { sanitiseNativeCss } from '@adspherio/shared';

import type { Migration } from '@/db/migrator';

/**
 * Native unit CSS under the stricter sanitiser (plan 14 security review H1, M1): no
 * `box-shadow`, capped spacing and border widths, `text-decoration` only none/underline, no
 * CSS-wide keywords or system colours, readable text colours. Each stored `native.css` is checked
 * again: CSS that still passes is stored in its re-written form; CSS that fails is removed, so the
 * publisher's form shows what the ad server serves (the snapshot already skips it). `down` does
 * nothing: the removed CSS is gone, and it is what could make the label unreadable.
 */
export const nativeCssRecheck: Migration = {
  name: '20261213-002-native-css-recheck',
  async up({ db }) {
    const units = db.collection<{ _id: unknown; native?: { css?: string } }>('adUnits');
    const cursor = units.find({ 'native.css': { $exists: true } }, { projection: { native: 1 } });
    for await (const unit of cursor) {
      const css = unit.native?.css;
      if (typeof css !== 'string') continue;
      const checked = sanitiseNativeCss(css);
      if (checked.errors.length === 0 && checked.css) {
        if (checked.css !== css)
          await units.updateOne({ _id: unit._id }, { $set: { 'native.css': checked.css } });
      } else await units.updateOne({ _id: unit._id }, { $unset: { 'native.css': '' } });
    }
  },
  async down() {
    // Nothing to undo (see above): the older code serves the re-written CSS as it is.
  },
};
