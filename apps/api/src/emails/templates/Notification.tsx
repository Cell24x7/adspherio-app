import { personNameSchema } from '@adspherio/shared';
import { z } from 'zod';

import { SAMPLE_BRAND, type Brand } from '../brand';
import { Button, Heading, InfoBox, KeyValueTable, Layout, Paragraph } from '../components';

/**
 * NTF-01: the email side of every notification. The notification type registry fills in the
 * title, paragraphs and details, so new notification types need no new template.
 */
export const propsSchema = z.strictObject({
  name: personNameSchema,
  title: z.string().min(1).max(150),
  paragraphs: z.array(z.string().min(1).max(1_000)).min(1).max(6),
  details: z
    .array(z.strictObject({ label: z.string().max(60), value: z.string().max(200) }))
    .max(10)
    .optional(),
  notice: z
    .strictObject({ tone: z.enum(['info', 'warning']), text: z.string().max(500) })
    .optional(),
  cta: z.strictObject({ label: z.string().max(40), url: z.url() }).optional(),
});
export type NotificationEmailProps = z.infer<typeof propsSchema>;

export const subject = (props: NotificationEmailProps): string => props.title;

export function NotificationEmail({
  brand,
  name,
  title,
  paragraphs,
  details,
  notice,
  cta,
}: NotificationEmailProps & { brand: Brand }) {
  return (
    <Layout brand={brand} preview={paragraphs[0] ?? title}>
      <Heading>{title}</Heading>
      <Paragraph>Hi {name},</Paragraph>
      {paragraphs.map((text) => (
        <Paragraph key={text}>{text}</Paragraph>
      ))}
      {details?.length ? <KeyValueTable rows={details} /> : null}
      {notice ? <InfoBox tone={notice.tone}>{notice.text}</InfoBox> : null}
      {cta ? <Button href={cta.url}>{cta.label}</Button> : null}
    </Layout>
  );
}

NotificationEmail.PreviewProps = {
  brand: SAMPLE_BRAND,
  name: 'Riya',
  title: 'New login to your Adspherio account',
  paragraphs: ['We noticed a login from a device you have not used before.'],
  details: [
    { label: 'Device', value: 'Chrome on Windows' },
    { label: 'Time', value: '7 Dec 2026, 7:15 pm IST' },
  ],
  notice: { tone: 'warning', text: 'Not you? Change your password and log out of all devices.' },
  cta: { label: 'Review account security', url: 'http://localhost:5173/settings/security' },
} satisfies NotificationEmailProps & { brand: Brand };

export default NotificationEmail;
