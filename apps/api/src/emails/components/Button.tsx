import { Button as REButton, Section } from '@react-email/components';
import type { ReactNode } from 'react';

import { emailTheme as t } from './theme';

export function Button({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Section style={{ margin: '20px 0' }}>
      <REButton
        href={href}
        style={{
          display: 'inline-block',
          padding: '12px 22px',
          borderRadius: '8px',
          backgroundColor: t.primary,
          color: '#FFFFFF',
          fontSize: '15px',
          fontWeight: 600,
          textDecoration: 'none',
          fontFamily: t.fontFamily,
        }}
      >
        {children}
      </REButton>
    </Section>
  );
}
