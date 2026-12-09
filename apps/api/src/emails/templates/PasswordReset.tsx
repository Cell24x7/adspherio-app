import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, InfoBox, Layout, Paragraph } from '../components';

/** AUTH-03: password reset link (1 hour, single use). */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  resetUrl: z.url(),
  expiresInMinutes: z.number().int().positive(),
});
export type PasswordResetProps = z.infer<typeof propsSchema>;

export const subject = (): string => 'Reset your Adspherio password';

export function PasswordReset({
  brand,
  name,
  resetUrl,
  expiresInMinutes,
}: PasswordResetProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Use this link to choose a new password.">
      <Heading>Reset your password</Heading>
      <Paragraph>
        Hi {name}, we received a request to reset the password of your Adspherio account.
      </Paragraph>
      <Button href={resetUrl}>Choose a new password</Button>
      <Paragraph muted>
        The link works once and expires in {expiresInMinutes} minutes. Resetting your password logs
        you out on every device.
      </Paragraph>
      <InfoBox tone="warning">
        Did not ask for this? You can ignore this email; your password stays the same.
      </InfoBox>
      <Paragraph muted>If the button does not work, open this link: {resetUrl}</Paragraph>
    </Layout>
  );
}

PasswordReset.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  resetUrl: 'http://localhost:5173/reset-password?token=sample-token-sample-token',
  expiresInMinutes: 60,
} satisfies PasswordResetProps & { brand: Brand };

export default PasswordReset;
