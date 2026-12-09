import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, InfoBox, Layout, Paragraph } from '../components';

/** AUTH-06: invitation to join the Adspherio admin team (7 days, single use). */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  invitedBy: personNameSchema,
  acceptUrl: z.url(),
  expiresInDays: z.number().int().positive(),
});
export type AdminInviteProps = z.infer<typeof propsSchema>;

export const subject = (props: AdminInviteProps): string =>
  `${props.invitedBy} invited you to the Adspherio admin team`;

export function AdminInvite({
  brand,
  name,
  invitedBy,
  acceptUrl,
  expiresInDays,
}: AdminInviteProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview="Accept the invitation and set your password.">
      <Heading>Join the Adspherio admin team</Heading>
      <Paragraph>
        Hi {name}, {invitedBy} invited you to be an admin on Adspherio. Accept the invitation to set
        your password.
      </Paragraph>
      <Button href={acceptUrl}>Accept invitation</Button>
      <InfoBox>
        Admin accounts must use two-factor login. Keep an authenticator app (such as Google
        Authenticator) ready: you will set it up at your first login.
      </InfoBox>
      <Paragraph muted>The invitation works once and expires in {expiresInDays} days.</Paragraph>
      <Paragraph muted>If the button does not work, open this link: {acceptUrl}</Paragraph>
    </Layout>
  );
}

AdminInvite.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Kabir',
  invitedBy: 'Lalit',
  acceptUrl: 'http://localhost:5173/accept-invite?token=sample-token-sample-token',
  expiresInDays: 7,
} satisfies AdminInviteProps & { brand: Brand };

export default AdminInvite;
