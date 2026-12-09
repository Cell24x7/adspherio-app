import {
  Body,
  Container,
  Head,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Section,
  Text,
} from '@react-email/components';
import type { ReactNode } from 'react';

import type { Brand } from '../brand';

import { emailTheme as t } from './theme';

export interface LayoutProps {
  brand: Brand;
  /** Inbox preview line shown next to the subject. */
  preview: string;
  children: ReactNode;
}

/**
 * Shared email shell: logo header, white card, footer. Max 600 px wide, mobile friendly.
 * Dark-mode safe: every block sets its own background and text colour, and the logo sits on white.
 */
export function Layout({ brand, preview, children }: LayoutProps) {
  return (
    <Html lang="en">
      <Head>
        <meta name="color-scheme" content="light" />
        <meta name="supported-color-schemes" content="light" />
      </Head>
      <Preview>{preview}</Preview>
      <Body
        style={{
          margin: 0,
          padding: '24px 12px',
          backgroundColor: t.pageBackground,
          fontFamily: t.fontFamily,
          color: t.text,
        }}
      >
        <Container
          style={{
            width: '100%',
            maxWidth: '600px',
            backgroundColor: t.cardBackground,
            border: `1px solid ${t.border}`,
            borderRadius: '12px',
            overflow: 'hidden',
          }}
        >
          <Section style={{ padding: '24px 32px 8px', backgroundColor: t.cardBackground }}>
            <Link href={brand.appUrl}>
              <Img
                src={brand.logoUrl}
                width="200"
                height="47"
                alt="Adspherio"
                style={{ display: 'block', border: 0 }}
              />
            </Link>
          </Section>
          <Section style={{ padding: '8px 32px 24px', backgroundColor: t.cardBackground }}>
            {children}
          </Section>
          <Hr style={{ borderColor: t.border, margin: 0 }} />
          <Section style={{ padding: '20px 32px', backgroundColor: t.cardBackground }}>
            <Text style={footerStrong}>Adspherio</Text>
            <Text style={footerText}>
              Need help? Email{' '}
              <Link href={`mailto:${brand.supportEmail}`} style={{ color: t.primary }}>
                {brand.supportEmail}
              </Link>{' '}
              or call {brand.supportPhone}.
            </Text>
            <Text style={footerText}>You received this because you have an Adspherio account.</Text>
            {/* TODO(ADM-05): registered company address from platform settings */}
            <Text style={footerText}>{brand.companyAddress}</Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

const footerText = {
  margin: '0 0 6px',
  fontSize: '12px',
  lineHeight: '18px',
  color: t.muted,
} as const;

const footerStrong = { ...footerText, fontWeight: 700, color: t.heading } as const;
