import { Bell, Plus, Wallet } from 'lucide-react';

import { formatINR, formatINRCompact, paise } from '@adspherio/shared/money';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { BRAND_COLORS, BRAND_LOGO_URL, CHART_COLORS } from '@/lib/brand';

const SWATCHES: { name: string; token: string; hex: string }[] = [
  { name: 'Primary Blue', token: 'brand-blue', hex: BRAND_COLORS.blue },
  { name: 'Deep Navy', token: 'brand-navy', hex: BRAND_COLORS.navy },
  { name: 'Accent Orange', token: 'brand-orange', hex: BRAND_COLORS.orange },
  { name: 'Light Blue', token: 'brand-light-blue', hex: BRAND_COLORS.lightBlue },
  { name: 'Background', token: 'page', hex: BRAND_COLORS.background },
  { name: 'Border', token: 'line', hex: BRAND_COLORS.border },
  { name: 'Muted Text', token: 'muted-text', hex: BRAND_COLORS.mutedText },
  { name: 'Success', token: 'success', hex: BRAND_COLORS.success },
  { name: 'Warning', token: 'warning', hex: BRAND_COLORS.warning },
  { name: 'Error', token: 'error', hex: BRAND_COLORS.error },
  { name: 'Info', token: 'info', hex: BRAND_COLORS.info },
];

/** Dev-only page (/dev/theme): every theme token and base component in one place (UI-01). */
export function ThemePreview() {
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between bg-brand-navy px-6 py-4 text-white">
        <span className="font-heading text-lg font-bold">Adspherio theme</span>
        <span className="text-sm text-white/70">Navy sidebar / header colour</span>
      </header>

      <main className="mx-auto max-w-5xl space-y-10 p-6">
        <section className="space-y-3">
          <h2 className="text-xl">Logo</h2>
          <img src={BRAND_LOGO_URL} alt="Adspherio" className="h-12" />
        </section>

        <section className="space-y-3">
          <h2 className="text-xl">Colours</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {SWATCHES.map((swatch) => (
              <div
                key={swatch.token}
                className="overflow-hidden rounded-card border bg-card shadow-card"
              >
                <div className="h-16 border-b" style={{ background: swatch.hex }} />
                <div className="p-3 text-sm">
                  <div className="font-semibold">{swatch.name}</div>
                  <div className="text-muted-foreground">
                    {swatch.hex} · <code>{swatch.token}</code>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            Chart order:
            {CHART_COLORS.map((color) => (
              <span
                key={color}
                className="inline-block size-5 rounded-full"
                style={{ background: color }}
              />
            ))}
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl">Type</h2>
          <h1 className="text-4xl">Heading · Plus Jakarta Sans</h1>
          <p>Body text · Inter. Easy to read in tables, forms and dashboards.</p>
          <p className="text-muted-foreground">
            Muted text for labels, hints and secondary details.
          </p>
          <table className="text-sm">
            <tbody>
              {[118_000, 1_23_45_678, 9_87_65_43_210].map((value) => (
                <tr key={value} className="border-b">
                  <td className="py-1 pr-8 text-right">{formatINR(paise(value))}</td>
                  <td className="py-1 text-right text-muted-foreground">
                    {formatINRCompact(paise(value))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl">Components</h2>
          <div className="flex flex-wrap gap-3">
            <Button>
              <Plus /> Create campaign
            </Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Reject</Button>
            <Button variant="link">Link</Button>
            <Button disabled>Saving…</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge variant="success">Active</Badge>
            <Badge variant="warning">Pending review</Badge>
            <Badge variant="error">Rejected</Badge>
            <Badge variant="info">Info</Badge>
            <Badge variant="accent">New</Badge>
            <Badge variant="outline">Draft</Badge>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Wallet className="size-5 text-brand-blue" /> Wallet balance
                </CardTitle>
                <CardDescription>Card: 12px corners, thin border, soft shadow.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="font-heading text-3xl font-bold text-brand-navy">
                  {formatINR(paise(9_86_372))}
                </div>
                <p className="mt-1 text-sm text-success">+12.4% vs last week</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Bell className="size-5 text-brand-orange" /> Form controls
                </CardTitle>
                <CardDescription>Inputs and buttons: 8px corners.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="theme-email">Email</Label>
                  <Input id="theme-email" type="email" placeholder="you@company.com" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="theme-gstin">GSTIN</Label>
                  <Input id="theme-gstin" aria-invalid defaultValue="27ABCDE1234F1Z" />
                  <p className="text-xs text-destructive">GSTIN must be 15 characters</p>
                </div>
              </CardContent>
            </Card>
          </div>
        </section>
      </main>
    </div>
  );
}
