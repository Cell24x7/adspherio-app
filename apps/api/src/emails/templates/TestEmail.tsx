import { formatINR, paise, personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, InfoBox, KeyValueTable, Layout, Paragraph } from '../components';

/** Proves the layout and every shared piece. AUTH, WAL, PAY and NTF add the real templates. */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  message: z.string().trim().max(500).optional(),
});
export type TestEmailProps = z.infer<typeof propsSchema>;

export const subject = (props: TestEmailProps): string => `Adspherio test email for ${props.name}`;

export function TestEmail({ brand, name, message }: TestEmailProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Your Adspherio email setup works.">
      <Heading>Hello {name}, email works!</Heading>
      <Paragraph>
        This is a test email from Adspherio. If you can read this with the logo above and the footer
        below, the layout, the queue and the email provider all work.
      </Paragraph>
      {message ? <InfoBox>{message}</InfoBox> : null}
      <KeyValueTable
        rows={[
          { label: 'Top-up', value: formatINR(paise(100_000)) },
          { label: 'GST (18%)', value: formatINR(paise(18_000)) },
          { label: 'Total', value: formatINR(paise(118_000)), strong: true },
        ]}
      />
      <InfoBox tone="warning">Sample amounts only. Nothing was charged.</InfoBox>
      <Button href={brand.appUrl}>Open Adspherio</Button>
      <Paragraph muted>If the button does not work, open {brand.appUrl} in your browser.</Paragraph>
    </Layout>
  );
}

/** Props for the React Email preview server (`pnpm --filter @adspherio/api email:preview`). */
TestEmail.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Lalit',
  message: 'Preview message',
} satisfies TestEmailProps & { brand: Brand };

export default TestEmail;
