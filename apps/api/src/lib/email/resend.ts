import { Resend } from 'resend';

import type { EmailMessage, EmailProvider } from './types';

/** Tag values may only contain letters, numbers, underscores and dashes. */
const tagValue = (value: string) => value.replace(/[^\w-]/g, '_').slice(0, 256);

/** Resend HTTP API (staging and production). */
export function createResendProvider({
  apiKey,
  from,
}: {
  apiKey: string;
  from: string;
}): EmailProvider {
  const resend = new Resend(apiKey);
  return {
    name: 'resend',
    async send(message: EmailMessage) {
      const { data, error } = await resend.emails.send({
        from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((file) => ({
                filename: file.filename,
                content: file.content,
                contentType: file.contentType,
              })),
            }
          : {}),
        ...(message.tags
          ? {
              tags: Object.entries(message.tags).map(([name, value]) => ({
                name: tagValue(name),
                value: tagValue(value),
              })),
            }
          : {}),
      });
      if (error || !data)
        throw new Error(`resend: ${error?.name ?? 'error'}: ${error?.message ?? 'no data'}`);
      return { providerMessageId: data.id };
    },
  };
}
