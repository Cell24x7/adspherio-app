import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, Layout, Paragraph } from '../components';

/** AUTH-01: email verification link (24 hours, single use). */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  verifyUrl: z.url(),
  expiresInHours: z.number().int().positive(),
});
export type VerifyEmailProps = z.infer<typeof propsSchema>;

export const subject = (): string => 'Verify your email for Adspherio';

export function VerifyEmail({
  brand,
  name,
  verifyUrl,
  expiresInHours,
}: VerifyEmailProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Confirm your email to finish creating your Adspherio account.">
      <Heading>Welcome to Adspherio, {name}</Heading>
      <Paragraph>
        Please confirm this is your email address to continue setting up your account.
      </Paragraph>
      <Button href={verifyUrl}>Verify email</Button>
      <Paragraph muted>
        This link works once and expires in {expiresInHours} hours. If you did not sign up, you can
        ignore this email.
      </Paragraph>
      <Paragraph muted>If the button does not work, open this link: {verifyUrl}</Paragraph>
    </Layout>
  );
}

VerifyEmail.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  verifyUrl: 'http://localhost:5173/verify-email?token=sample-token-sample-token',
  expiresInHours: 24,
} satisfies VerifyEmailProps & { brand: Brand };

export default VerifyEmail;
