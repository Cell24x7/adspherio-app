import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { CodeBlock } from '@/components/ui/code-block';
import { Alert } from '@/components/ui/feedback';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PageHeader } from '@/layouts/PanelLayout';

const SITE_SCRIPT =
  '<script async src="https://ads.adspherio.com/tag.js" data-site="YOUR_SITE_ID"></script>';

const CSP = `script-src  ... https://ads.adspherio.com;
connect-src ... https://ads.adspherio.com;
frame-src   ... https://ads.adspherio.com;
img-src     ... https://ads.adspherio.com https://cdn.adspherio.com;
media-src   ... https://cdn.adspherio.com;`;

const OPT_OUT = '<meta name="adspherio-auto" content="off">';

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-light-blue text-sm font-semibold text-brand-blue">
        {n}
      </span>
      <div className="min-w-0 flex-1 space-y-2 text-sm">
        <p className="font-medium text-brand-navy">{title}</p>
        {children}
      </div>
    </li>
  );
}

const PROBLEMS: { q: string; a: ReactNode }[] = [
  {
    q: 'The ad space is empty',
    a: 'Real ads only show once your website is approved. There may also be no ad for this visitor right now; the space then closes up. Open the test link (?adspherio_test=1) to check the code itself.',
  },
  {
    q: '“Tag not detected yet” on the website page',
    a: 'We have not counted a real ad view yet. Check the site script is on every page, that the page is on the approved domain (www. and the bare domain both count), and that a caching plugin is not serving an old copy of the page.',
  },
  {
    q: 'Ads show on my test site but not on the real one',
    a: 'Ads only serve on the domain you added. A staging site or a different subdomain needs to be added as its own website.',
  },
  {
    q: 'I see “Refused to load the script” in the browser console',
    a: 'Your Content Security Policy blocks the tag. Add the domains in the Content Security Policy tab.',
  },
  {
    q: 'An ad blocker is on',
    a: 'Visitors with ad blockers do not see ads. This is normal and nothing on your side needs to change.',
  },
  {
    q: 'I do not want ads on one page',
    a: (
      <>
        Add <code>{OPT_OUT}</code> inside the <code>&lt;head&gt;</code> of that page.
      </>
    ),
  },
];

/** TAG-08: how to add the ad code to a website. */
export function InstallGuidePage() {
  return (
    <>
      <PageHeader
        title="Install guide"
        description="Add one line to your website, once. It takes about five minutes."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>One line of code</CardTitle>
              <CardDescription>
                Copy your real site script (with your ID) from{' '}
                <Link to="/publisher/sites" className="text-brand-blue underline">
                  Websites
                </Link>{' '}
                → your website → Ads.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm">
                <strong>Site script:</strong> once, inside the <code>&lt;head&gt;</code> of every
                page. It loads in the background and never slows your page.
              </p>
              <CodeBlock label="Site script" code={SITE_SCRIPT} />
              <p className="text-sm">
                <strong>That is all.</strong> The script places the ads itself: inside your
                articles, at the end of the content and in a slim bar at the bottom of the screen.
                Adspherio chooses and improves the spaces; you never paste code per ad.
              </p>
            </CardContent>
          </Card>
          <Tabs defaultValue="html" className="space-y-3">
            <TabsList className="h-auto flex-wrap justify-start">
              <TabsTrigger value="html">Plain HTML</TabsTrigger>
              <TabsTrigger value="wordpress">WordPress</TabsTrigger>
              <TabsTrigger value="spa">Single-page apps</TabsTrigger>
              <TabsTrigger value="csp">Content Security Policy</TabsTrigger>
            </TabsList>
            <TabsContent value="html">
              <Card>
                <CardContent className="pt-6">
                  <ol className="space-y-5">
                    <Step n={1} title="Paste the site script into the <head> of every page">
                      <p className="text-muted-foreground">
                        If your pages share a header file or template, add it there once.
                      </p>
                    </Step>
                    <Step n={2} title="Publish, then open the test link">
                      <p className="text-muted-foreground">
                        Add <code>?adspherio_test=1</code> to your page address. You will see a test
                        ad, which is not counted or paid.
                      </p>
                    </Step>
                  </ol>
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="wordpress">
              <Card>
                <CardContent className="pt-6">
                  <ol className="space-y-5">
                    <Step n={1} title="Add the site script to the header">
                      <p className="text-muted-foreground">
                        Install a header and footer code plugin (for example “WPCode” or “Insert
                        Headers and Footers”), open its settings and paste the site script into the{' '}
                        <strong>Header</strong> box. Some themes have this box under Appearance →
                        Customize.
                      </p>
                    </Step>
                    <Step n={2} title="Clear your cache">
                      <p className="text-muted-foreground">
                        If you use a caching plugin (WP Rocket, W3 Total Cache, LiteSpeed…), clear
                        its cache. Do not let it “delay” or “combine” our script.
                      </p>
                    </Step>
                    <Step n={3} title="Open the test link">
                      <p className="text-muted-foreground">
                        Visit any page with <code>?adspherio_test=1</code> at the end.
                      </p>
                    </Step>
                  </ol>
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="spa">
              <Card>
                <CardContent className="space-y-3 pt-6 text-sm">
                  <p>
                    Put the site script once in your main HTML file or root layout (for example{' '}
                    <code>index.html</code>, or the <code>&lt;head&gt;</code> of a Next.js layout).
                    The script places the ads after the page has loaded, and again after route
                    changes.
                  </p>
                  <p className="text-muted-foreground">
                    To keep ads off one page, add <code>{OPT_OUT}</code> to it.
                  </p>
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="csp">
              <Card>
                <CardContent className="space-y-3 pt-6 text-sm">
                  <p>
                    If your website sends a <code>Content-Security-Policy</code> header, add our
                    domains to it. Keep your own entries where the <code>...</code> is.
                  </p>
                  <CodeBlock label="Content-Security-Policy" code={CSP} />
                  <p className="text-muted-foreground">
                    Ads show inside a sandboxed frame, so they cannot read or change your page.
                  </p>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Common problems</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {PROBLEMS.map((problem) => (
                <details key={problem.q} className="group text-sm">
                  <summary className="cursor-pointer font-medium text-brand-navy">
                    {problem.q}
                  </summary>
                  <p className="mt-1.5 text-muted-foreground">{problem.a}</p>
                </details>
              ))}
            </CardContent>
          </Card>
          <Alert tone="info" title="Also add ads.txt">
            Each website page shows your ads.txt line. Adding it helps you earn more, because
            advertisers trust that we may sell ads on your website.
          </Alert>
        </div>
      </div>
    </>
  );
}
