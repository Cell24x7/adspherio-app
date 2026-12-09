import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, Layout, Paragraph } from '../components';

/**
 * AUTH-01: someone signed up with an email that already has an account. The signup screen looks
 * the same either way, so nobody can find out which emails are registered.
 */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  loginUrl: z.url(),
  resetUrl: z.url(),
});
export type AccountExistsProps = z.infer<typeof propsSchema>;

export const subject = (): string => 'You already have an Adspherio account';

export function AccountExists({
  brand,
  name,
  loginUrl,
  resetUrl,
}: AccountExistsProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Someone tried to sign up with your email address.">
      <Heading>You already have an account</Heading>
      <Paragraph>
        Hi {name}, someone (probably you) tried to create a new Adspherio account with this email
        address. You already have one, so no new account was created.
      </Paragraph>
      <Button href={loginUrl}>Log in</Button>
      <Paragraph muted>Forgot your password? Reset it here: {resetUrl}</Paragraph>
      <Paragraph muted>If this was not you, you can ignore this email.</Paragraph>
    </Layout>
  );
}

AccountExists.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  loginUrl: 'http://localhost:5173/login',
  resetUrl: 'http://localhost:5173/forgot-password',
} satisfies AccountExistsProps & { brand: Brand };

export default AccountExists;
