import { Compass, Lock } from 'lucide-react';
import { Link } from 'react-router';

import { useDocumentTitle } from '@/app/meta';
import { Button } from '@/components/ui/button';
import { BRAND_LOGO_URL } from '@/lib/brand';

function ErrorPage({
  code,
  title,
  text,
  icon: Icon,
}: {
  code: string;
  title: string;
  text: string;
  icon: typeof Lock;
}) {
  useDocumentTitle();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6 text-center">
      <img src={BRAND_LOGO_URL} alt="Adspherio" className="h-8" />
      <Icon className="size-12 text-brand-blue" />
      <div className="space-y-2">
        <p className="font-heading text-5xl font-bold text-brand-navy">{code}</p>
        <h1 className="text-xl">{title}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{text}</p>
      </div>
      <Button asChild>
        <Link to="/">Go to your home page</Link>
      </Button>
    </main>
  );
}

export function ForbiddenPage() {
  return (
    <ErrorPage
      code="403"
      title="You do not have access"
      text="This page is for another type of account. If you think this is a mistake, contact support."
      icon={Lock}
    />
  );
}

export function NotFoundPage() {
  return (
    <ErrorPage
      code="404"
      title="Page not found"
      text="The link may be old or mistyped."
      icon={Compass}
    />
  );
}
