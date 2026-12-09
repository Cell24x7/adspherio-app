import { Section, Text } from '@react-email/components';
import type { ReactNode } from 'react';

import { emailTheme as t } from './theme';

/** Highlighted note. `warning` uses the brand orange. */
export function InfoBox({
  children,
  tone = 'info',
}: {
  children: ReactNode;
  tone?: 'info' | 'warning';
}) {
  const warning = tone === 'warning';
  return (
    <Section
      style={{
        margin: '16px 0',
        padding: '12px 16px',
        borderRadius: '8px',
        backgroundColor: warning ? t.warningBackground : t.infoBackground,
        borderLeft: `4px solid ${warning ? t.warningBorder : t.primary}`,
      }}
    >
      <Text
        style={{
          margin: 0,
          fontSize: '14px',
          lineHeight: '22px',
          color: t.text,
          fontFamily: t.fontFamily,
        }}
      >
        {children}
      </Text>
    </Section>
  );
}
