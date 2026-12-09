import { Column, Row, Section, Text } from '@react-email/components';

import { emailTheme as t } from './theme';

export interface KeyValueRow {
  label: string;
  /** Already formatted (e.g. with formatINR from @adspherio/shared). */
  value: string;
  /** Bold row, e.g. the total on an invoice. */
  strong?: boolean;
}

/** Label/value rows, for amounts on invoices, top-ups and payouts. */
export function KeyValueTable({ rows }: { rows: readonly KeyValueRow[] }) {
  return (
    <Section style={{ margin: '16px 0', border: `1px solid ${t.border}`, borderRadius: '8px' }}>
      {rows.map((row, index) => (
        <Row key={row.label} style={{ borderTop: index === 0 ? 'none' : `1px solid ${t.border}` }}>
          <Column style={{ padding: '10px 14px' }}>
            <Text style={{ ...cell, color: t.muted }}>{row.label}</Text>
          </Column>
          <Column style={{ padding: '10px 14px', textAlign: 'right' }}>
            <Text style={{ ...cell, color: t.heading, fontWeight: row.strong ? 700 : 500 }}>
              {row.value}
            </Text>
          </Column>
        </Row>
      ))}
    </Section>
  );
}

const cell = { margin: 0, fontSize: '14px', lineHeight: '20px', fontFamily: t.fontFamily } as const;
