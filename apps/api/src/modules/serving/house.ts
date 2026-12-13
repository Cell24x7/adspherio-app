/**
 * House and test creatives (SRV-07, TAG-07; plan 07 G9): a plain SVG made for each standard
 * size, in the brand colours. No external fonts or images, so it is safe in any page.
 */
import { getAdSize } from '@adspherio/shared';

const NAVY = '#0B1F3A';
const BLUE = '#2563EB';
const ORANGE = '#FF7A1A';

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0).toString()};`);

/**
 * Test images of native cards (plan 14 N14): `native` is the 1200×628 image, `native-logo` the
 * logo. Native units have no house ad, so these are only ever test images.
 */
function nativeTestSvg(kind: 'native' | 'native-logo'): string {
  if (kind === 'native-logo')
    return `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" role="img" aria-label="Adspherio">
<rect width="96" height="96" rx="20" fill="${NAVY}"/><circle cx="48" cy="48" r="26" fill="${BLUE}"/><circle cx="62" cy="34" r="10" fill="${ORANGE}"/>
</svg>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="628" viewBox="0 0 1200 628" role="img" aria-label="Test ad">
<rect width="1200" height="628" fill="#F8FAFC"/>
<circle cx="1080" cy="110" r="260" fill="${BLUE}" opacity="0.25"/>
<circle cx="90" cy="600" r="170" fill="${ORANGE}" opacity="0.25"/>
<g font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" text-anchor="middle" fill="${NAVY}">
<text x="600" y="290" font-size="84" font-weight="700">Test ad</text>
<text x="600" y="370" font-size="40" opacity="0.85">Your Adspherio native unit works</text>
</g>
<rect x="3" y="3" width="1194" height="622" fill="none" stroke="${BLUE}" stroke-width="6" stroke-dasharray="18 12"/>
</svg>`;
}

/** The SVG for `300x250` and the other standard sizes; null for any other size. */
export function houseSvg(sizeKey: string, test = false): string | null {
  if (sizeKey === 'native' || sizeKey === 'native-logo') return nativeTestSvg(sizeKey);
  const size = getAdSize(sizeKey);
  if (!size) return null;
  const { width, height } = size;
  const short = Math.min(width, height);
  const wide = width / height >= 3;
  const title = test ? 'Test ad' : 'Advertise with Adspherio';
  const line = test
    ? 'Your Adspherio ad code works'
    : 'Reach people in your city, pincode by pincode';
  const button = test ? '' : 'Start today';
  const titleSize = Math.max(11, Math.round(wide ? height * 0.24 : short * 0.1));
  const lineSize = Math.max(9, Math.round(titleSize * 0.6));
  const pad = Math.round(short * 0.08);
  const textX = wide ? pad : width / 2;
  const anchor = wide ? 'start' : 'middle';
  const titleY = wide ? height / 2 - lineSize * 0.2 : height * 0.42;
  const lineY = titleY + titleSize * 0.95;
  const showLine = wide ? height >= 60 : height >= 90;
  const buttonW = Math.round(Math.max(70, titleSize * 5));
  const buttonH = Math.round(Math.max(20, titleSize * 1.6));
  const buttonX = wide ? width - pad - buttonW : (width - buttonW) / 2;
  const buttonY = wide
    ? (height - buttonH) / 2
    : Math.min(height - pad - buttonH, lineY + lineSize * 1.4);
  const showButton = Boolean(button) && (wide ? width >= 468 : height >= 200);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}">
<rect width="${width}" height="${height}" fill="${test ? '#F8FAFC' : NAVY}"/>
<circle cx="${width - short * 0.15}" cy="${short * 0.15}" r="${short * 0.35}" fill="${BLUE}" opacity="0.35"/>
<circle cx="${short * 0.1}" cy="${height - short * 0.05}" r="${short * 0.2}" fill="${ORANGE}" opacity="0.3"/>
<g font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" text-anchor="${anchor}" fill="${test ? NAVY : '#FFFFFF'}">
<text x="${textX}" y="${titleY}" font-size="${titleSize}" font-weight="700">${escape(title)}</text>
${showLine ? `<text x="${textX}" y="${lineY}" font-size="${lineSize}" opacity="0.85">${escape(line)}</text>` : ''}
</g>
${
  showButton
    ? `<rect x="${buttonX}" y="${buttonY}" width="${buttonW}" height="${buttonH}" rx="${buttonH / 2}" fill="${ORANGE}"/>
<text x="${buttonX + buttonW / 2}" y="${buttonY + buttonH * 0.66}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="${Math.round(buttonH * 0.45)}" font-weight="700" text-anchor="middle" fill="#FFFFFF">${escape(button)}</text>`
    : ''
}
${test ? `<rect x="1" y="1" width="${width - 2}" height="${height - 2}" fill="none" stroke="${BLUE}" stroke-width="2" stroke-dasharray="6 4"/>` : ''}
</svg>`;
}
