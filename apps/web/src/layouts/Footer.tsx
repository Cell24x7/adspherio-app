import { usePublicConfig } from '@/lib/publicConfig';
import { SITE_LEGAL, siteUrl } from '@/lib/publicSite';

/** Support contact (no support tickets in Phase 1) and the legal pages on the website (plan 08). */
export function Footer({ className = '' }: { className?: string }) {
  const { supportEmail, supportPhone } = usePublicConfig();
  return (
    <footer
      className={`flex flex-col items-center justify-between gap-2 py-6 text-xs text-muted-foreground sm:flex-row ${className}`}
    >
      <span>
        © {new Date().getFullYear()}{' '}
        <a className="hover:underline" href={siteUrl()}>
          Adspherio
        </a>
        {' · '}
        <a className="hover:underline" href={SITE_LEGAL.terms}>
          Terms
        </a>
        {' · '}
        <a className="hover:underline" href={SITE_LEGAL.privacy}>
          Privacy
        </a>
      </span>
      <span>
        Need help?{' '}
        <a className="text-brand-blue hover:underline" href={`mailto:${supportEmail}`}>
          {supportEmail}
        </a>
        {' · '}
        <a
          className="text-brand-blue hover:underline"
          href={`tel:${supportPhone.replace(/\s/g, '')}`}
        >
          {supportPhone}
        </a>
      </span>
    </footer>
  );
}
