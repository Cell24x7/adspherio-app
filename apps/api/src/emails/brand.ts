/**
 * Brand values passed into every email. Emails never read env directly, so the React Email preview
 * server can render them without the API's config.
 */
export interface Brand {
  /** Absolute URL of the 2x PNG logo (never SVG: Gmail and Outlook do not show it). */
  logoUrl: string;
  appUrl: string;
  supportEmail: string;
  supportPhone: string;
  /** TODO(ADM-05): real registered company address from platform settings. */
  companyAddress: string;
}

/** Key of the email logo in the public bucket. */
export const EMAIL_LOGO_KEY = 'brand/adspherio-logo-email@2x.png';

export const COMPANY_ADDRESS_PLACEHOLDER = 'Company address will appear here';

/** Used by the preview server and tests. */
export const SAMPLE_BRAND: Brand = {
  logoUrl: `http://localhost:9000/adspherio-public/${EMAIL_LOGO_KEY}`,
  appUrl: 'http://localhost:5173',
  supportEmail: 'support@adspherio.com',
  supportPhone: '+91 00000 00000',
  companyAddress: COMPANY_ADDRESS_PLACEHOLDER,
};
