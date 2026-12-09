export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Short labels for the provider's dashboard, e.g. { template: 'test' }. */
  tags?: Record<string, string>;
  /** Files sent with the email (for example the invoice PDF). */
  attachments?: EmailAttachment[];
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface EmailProvider {
  readonly name: 'smtp' | 'resend' | (string & {});
  send(message: EmailMessage): Promise<{ providerMessageId: string }>;
  close?(): Promise<void> | void;
}
