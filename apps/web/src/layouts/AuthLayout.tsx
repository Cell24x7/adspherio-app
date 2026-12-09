import { Outlet } from 'react-router';

import { useDocumentTitle } from '@/app/meta';
import { BRAND_LOGO_URL } from '@/lib/brand';
import { siteUrl } from '@/lib/publicSite';

import { Footer } from './Footer';

/** Login, signup and status pages (UI-03): the logo (linking to adspherio.com) and a centred card. */
export function AuthLayout() {
  useDocumentTitle();
  return (
    <div className="flex min-h-screen flex-col px-4">
      <main className="flex flex-1 flex-col items-center justify-center py-10">
        {/* The logo goes to the public website (plan 08). */}
        <a href={siteUrl()} aria-label="Adspherio website" className="mb-8">
          <img src={BRAND_LOGO_URL} alt="Adspherio" className="h-9" />
        </a>
        <div className="w-full max-w-md rounded-card border bg-card p-6 shadow-card sm:p-8">
          <Outlet />
        </div>
      </main>
      <Footer />
    </div>
  );
}

/** Heading block used at the top of auth cards. */
export function AuthHeading({
  title,
  description,
}: {
  title: string;
  description?: React.ReactNode;
}) {
  return (
    <div className="mb-6 space-y-1.5 text-center">
      <h1 className="text-2xl">{title}</h1>
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}
