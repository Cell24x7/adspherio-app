import { Heading as REHeading } from '@react-email/components';
import type { ReactNode } from 'react';

import { emailTheme as t } from './theme';

export function Heading({ children }: { children: ReactNode }) {
  return (
    <REHeading
      as="h1"
      style={{
        margin: '16px 0 12px',
        fontSize: '22px',
        lineHeight: '30px',
        fontWeight: 700,
        color: t.heading,
        fontFamily: t.fontFamily,
      }}
    >
      {children}
    </REHeading>
  );
}
