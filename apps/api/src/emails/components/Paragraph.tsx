import { Text } from '@react-email/components';
import type { ReactNode } from 'react';

import { emailTheme as t } from './theme';

export function Paragraph({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return (
    <Text
      style={{
        margin: '0 0 14px',
        fontSize: '15px',
        lineHeight: '24px',
        color: muted ? t.muted : t.text,
        fontFamily: t.fontFamily,
      }}
    >
      {children}
    </Text>
  );
}
