import nodemailer from 'nodemailer';

import type { EmailMessage, EmailProvider } from './types';

export interface SmtpConfig {
  host: string;
  port: number;
  from: string;
}

/** SMTP via nodemailer: Mailpit locally (SES SMTP can use it later). */
export function createSmtpProvider({ host, port, from }: SmtpConfig): EmailProvider {
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return {
    name: 'smtp',
    async send(message: EmailMessage) {
      const info = await transport.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
        ...(message.attachments?.length
          ? {
              attachments: message.attachments.map((file) => ({
                filename: file.filename,
                content: file.content,
                contentType: file.contentType,
              })),
            }
          : {}),
        headers: message.tags
          ? {
              'X-Adspherio-Tags': Object.entries(message.tags)
                .map(([k, v]) => `${k}=${v}`)
                .join(';'),
            }
          : undefined,
      });
      return { providerMessageId: info.messageId };
    },
    close() {
      transport.close();
    },
  };
}
