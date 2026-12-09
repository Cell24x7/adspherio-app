import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, Layout, Paragraph } from '../components';

/** AUTH-07: sent to the NEW address to confirm an email change (24 hours, single use). */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  newEmail: z.email(),
  confirmUrl: z.url(),
  expiresInHours: z.number().int().positive(),
});
export type EmailChangeProps = z.infer<typeof propsSchema>;

export const subject = (): string => 'Confirm your new email for Adspherio';

export function EmailChange({
  brand,
  name,
  newEmail,
  confirmUrl,
  expiresInHours,
}: EmailChangeProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Confirm the new email address for your Adspherio account.">
      <Heading>Confirm your new email</Heading>
      <Paragraph>
        Hi {name}, please confirm that {newEmail} should become the email address of your Adspherio
        account. Until you confirm, your old address keeps working.
      </Paragraph>
      <Button href={confirmUrl}>Confirm new email</Button>
      <Paragraph muted>The link works once and expires in {expiresInHours} hours.</Paragraph>
      <Paragraph muted>If the button does not work, open this link: {confirmUrl}</Paragraph>
    </Layout>
  );
}

EmailChange.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  newEmail: 'riya.new@example.com',
  confirmUrl: 'http://localhost:5173/confirm-email?token=sample-token-sample-token',
  expiresInHours: 24,
} satisfies EmailChangeProps & { brand: Brand };

export default EmailChange;
