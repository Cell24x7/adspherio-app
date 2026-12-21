import { env } from '@/config/env';
import { EMAIL_LOGO_KEY, type Brand, COMPANY_ADDRESS_PLACEHOLDER } from '@/emails/brand';
import { publicUrl } from '@/lib/storage';

import { createMailflowProvider } from './mailflow';
import { createResendProvider } from './resend';
import { createSmtpProvider } from './smtp';
import type { EmailProvider } from './types';

export type { EmailMessage, EmailProvider } from './types';

/** Builds the provider chosen by EMAIL_PROVIDER (env.ts already checked its settings). */
export function createEmailProvider(): EmailProvider {
  if (env.EMAIL_PROVIDER === 'resend') {
    return createResendProvider({ apiKey: env.RESEND_API_KEY as string, from: env.EMAIL_FROM });
  }
  return createSmtpProvider({
    host: env.SMTP_HOST as string,
    port: env.SMTP_PORT as number,
    from: env.EMAIL_FROM,
  });
}

let provider: EmailProvider | undefined;
let envProvider: EmailProvider | undefined;

/**
 * The shared provider: MailFlow when the super admin saved its API key in Platform settings
 * (checked on every email, cached 30 s), otherwise the one chosen by EMAIL_PROVIDER.
 */
export function getEmailProvider(): EmailProvider {
  provider ??= {
    name: 'auto',
    async send(message) {
      const { loadMailflowConfig } = await import('@/modules/email/emailSending.service');
      const mailflow = await loadMailflowConfig();
      if (mailflow) return createMailflowProvider(mailflow).send(message);
      envProvider ??= createEmailProvider();
      return envProvider.send(message);
    },
  };
  return provider;
}

export async function closeEmailProvider(): Promise<void> {
  await envProvider?.close?.();
  envProvider = undefined;
  provider = undefined;
}

/** Brand values from env only (preview server, scripts and the fallback below). */
export function brandFromEnv(): Brand {
  return {
    logoUrl: publicUrl(EMAIL_LOGO_KEY),
    appUrl: env.WEB_APP_URL,
    supportEmail: env.SUPPORT_EMAIL,
    supportPhone: env.SUPPORT_PHONE,
    companyAddress: COMPANY_ADDRESS_PLACEHOLDER,
  };
}

/**
 * Brand values for real emails (ADM-05): support contact and the registered address from the
 * platform settings, falling back to env and the placeholder until an admin fills them in.
 */
export async function brandFromSettings(): Promise<Brand> {
  const base = brandFromEnv();
  try {
    const { getSettings } = await import('@/modules/settings/settings.service');
    const company = await getSettings('company');
    const address = company.address
      ? [
          company.legalName,
          company.address.line1,
          company.address.line2,
          `${company.address.city} ${company.address.pincode}`,
          company.gstin ? `GSTIN ${company.gstin}` : null,
        ]
          .filter(Boolean)
          .join(', ')
      : base.companyAddress;
    return {
      ...base,
      supportEmail: company.supportEmail ?? base.supportEmail,
      supportPhone: company.supportPhone ?? base.supportPhone,
      companyAddress: address,
    };
  } catch {
    return base;
  }
}
