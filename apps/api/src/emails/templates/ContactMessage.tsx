import {
  CONTACT_ROLES,
  CONTACT_TOPICS,
  emailSchema,
  personNameSchema,
  type ContactRole,
  type ContactTopic,
} from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, KeyValueTable, Layout, Paragraph } from '../components';

/**
 * Plan 08: a message from the contact form on adspherio.com, sent to the support inbox. Reply-To
 * is the sender, so "Reply" in the mail app answers them directly.
 */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  email: emailSchema,
  phone: z.string().max(20).nullable(),
  role: z.enum(CONTACT_ROLES),
  topic: z.enum(CONTACT_TOPICS),
  message: z.string().min(1).max(2_000),
  receivedAt: z.string().min(1).max(60),
  adminUrl: z.url(),
});
export type ContactMessageProps = z.infer<typeof propsSchema>;

const ROLE_LABEL: Record<ContactRole, string> = {
  advertiser: 'Advertiser',
  publisher: 'Publisher',
  other: 'Something else',
};
const TOPIC_LABEL: Record<ContactTopic, string> = {
  general: 'General question',
  advertising: 'Advertising',
  publishing: 'Publishing',
  payments: 'Payments',
  report_ad: 'Report an ad',
  other: 'Other',
};

export const subject = (props: ContactMessageProps): string =>
  `Contact form: ${TOPIC_LABEL[props.topic]} from ${props.name}`;

export function ContactMessage({
  brand,
  name,
  email,
  phone,
  role,
  topic,
  message,
  receivedAt,
  adminUrl,
}: ContactMessageProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview={`${name} wrote through the contact form on the website.`}>
      <Heading>New message from the website</Heading>
      <KeyValueTable
        rows={[
          { label: 'Name', value: name },
          { label: 'Email', value: email },
          { label: 'Phone', value: phone ?? 'Not given' },
          { label: 'They are', value: ROLE_LABEL[role] },
          { label: 'Topic', value: TOPIC_LABEL[topic] },
          { label: 'Received', value: receivedAt },
        ]}
      />
      {message.split(/\n+/).map((line, index) => (
        <Paragraph key={index}>{line}</Paragraph>
      ))}
      <Paragraph muted>Reply to this email to answer {name} directly.</Paragraph>
      <Button href={adminUrl}>Open messages</Button>
    </Layout>
  );
}

ContactMessage.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya Sharma',
  email: 'riya@example.com',
  phone: '+919876543210',
  role: 'advertiser',
  topic: 'advertising',
  message: 'Hello, I run a bakery in Jaipur.\nCan I show ads only in my city?',
  receivedAt: '8 Dec 2026, 10:30 am',
  adminUrl: 'http://localhost:5173/admin/messages',
} satisfies ContactMessageProps & { brand: Brand };

export default ContactMessage;
