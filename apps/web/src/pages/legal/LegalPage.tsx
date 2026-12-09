import { AD_POLICY_VERSION, PRIVACY_VERSION, TERMS_VERSION } from '@adspherio/shared';

import { Alert } from '@/components/ui/feedback';
import { AuthHeading } from '@/layouts/AuthLayout';
import { SITE_LEGAL } from '@/lib/publicSite';

const PAGES = {
  terms: { title: 'Terms of Service', version: TERMS_VERSION, siteUrl: SITE_LEGAL.terms },
  privacy: { title: 'Privacy Policy', version: PRIVACY_VERSION, siteUrl: SITE_LEGAL.privacy },
  'ad-policy': {
    title: 'Ad content policy',
    version: AD_POLICY_VERSION,
    siteUrl: SITE_LEGAL.adPolicy,
  },
} as const;

/**
 * Legal texts. The full Terms and Privacy Policy are on adspherio.com (plan 08); this page shows
 * the version signup records and links there. The ad content policy (REV-02) is accepted on every
 * ad, so its summary stays here too.
 */
export function LegalPage({ page }: { page: keyof typeof PAGES }) {
  const { title, version, siteUrl } = PAGES[page];
  return (
    <div className="space-y-4">
      <AuthHeading title={title} description={`Version ${version}`} />
      <Alert tone="info">
        The current version is on adspherio.com:{' '}
        <a href={siteUrl} className="font-medium text-brand-blue hover:underline">
          read the {title}
        </a>
        .
      </Alert>
      {page === 'ad-policy' ? <AdPolicy /> : null}
    </div>
  );
}

const PROHIBITED = [
  ['Illegal products and services', 'Anything that is illegal in India, or where the ad is shown.'],
  ['Adult content', 'Nudity, sexual content, escort services and adult products.'],
  ['Weapons', 'Guns, ammunition, explosives and weapon parts.'],
  ['Drugs', 'Recreational drugs, and prescription medicines sold without a prescription.'],
  ['Hate', 'Content against people for their religion, caste, gender, origin or disability.'],
  ['Scams', 'Get-rich-quick offers, fake giveaways, phishing and malware.'],
  ['Fake claims', 'Miracle cures, fake reviews, fake news, and claims you cannot prove.'],
] as const;

const RESTRICTED = [
  ['Alcohol', 'Only where the law allows it, never aimed at people under 25.'],
  ['Gambling and real-money games', 'Only legal operators, with the warnings the law needs.'],
  ['Dating', 'No sexual content; only services for adults.'],
  ['Crypto and investing', 'No promised returns; SEBI and RBI rules apply.'],
  ['Political', 'Must say who paid for it, and follow Election Commission rules.'],
  ['Health and medicine', 'No claims to cure diseases; follow the drugs and magic remedies law.'],
] as const;

function AdPolicy() {
  return (
    <div className="space-y-6 text-sm leading-relaxed">
      <p>
        Every ad on Adspherio is checked by our team before it runs. By sending an ad for review you
        confirm it follows this policy. We may reject, pause or remove any ad that breaks it, and
        close accounts that break it again and again.
      </p>
      <section className="space-y-2">
        <h2 className="text-lg">Not allowed</h2>
        <ul className="list-disc space-y-1 pl-5">
          {PROHIBITED.map(([name, text]) => (
            <li key={name}>
              <strong>{name}:</strong> {text}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg">Allowed with limits</h2>
        <p>
          These ads must use the matching ad category. They only show on websites that have chosen
          to allow that category.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          {RESTRICTED.map(([name, text]) => (
            <li key={name}>
              <strong>{name}:</strong> {text}
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-2">
        <h2 className="text-lg">Every ad</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li>The landing page opens, uses https, and matches what the ad promises.</li>
          <li>Images and videos are clear, readable and the right size.</li>
          <li>No fake buttons, fake system messages or flashing designed to trick people.</li>
          <li>You own the right to use every image, video, logo and brand name in the ad.</li>
        </ul>
      </section>
    </div>
  );
}
