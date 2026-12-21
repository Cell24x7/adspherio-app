import type { EmailMessage, EmailProvider } from './types';

export interface MailflowConfig {
  apiUrl: string;
  apiKey: string;
  fromName: string;
  fromEmail: string;
}

const TIMEOUT_MS = 20_000;

/**
 * MailFlow send API (`POST /api/v1/send`, `x-api-key` header). It sends through the workspace's
 * own SMTP servers and verified domain. The API takes no attachments, so an email with files (an
 * invoice) goes out without them; the invoice can still be downloaded in the panel.
 */
export function createMailflowProvider(
  config: MailflowConfig,
  fetchImpl: typeof fetch = fetch,
): EmailProvider {
  return {
    name: 'mailflow',
    async send(message: EmailMessage) {
      const response = await fetchImpl(config.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
        body: JSON.stringify({
          from: { name: config.fromName, email: config.fromEmail },
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
          ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = (await response.json().catch(() => null)) as {
        messageId?: string;
        message?: string | string[];
        data?: { messageId?: string };
      } | null;
      if (!response.ok) {
        const reason = Array.isArray(body?.message) ? body.message.join('; ') : body?.message;
        // Never include the request (it holds the key) in the error.
        throw new Error(`mailflow: ${response.status.toString()} ${reason ?? response.statusText}`);
      }
      const id = body?.messageId ?? body?.data?.messageId;
      return { providerMessageId: id ?? `mailflow-${Date.now().toString()}` };
    },
  };
}
