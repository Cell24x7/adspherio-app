import { emailSchema } from '@adspherio/shared';
import type { Types } from 'mongoose';

import { templateFor, type TemplateName, type TemplateProps } from '@/emails/registry';
import { enqueueEmail, type EmailJobData } from '@/jobs/queues';

import { EmailLogModel } from './emailLog.model';

export interface SendEmailInput<N extends TemplateName> {
  template: N;
  to: string;
  props: TemplateProps<N>;
  /** What the email is about, e.g. { type: 'invoice', id }. */
  related?: { type: string; id: Types.ObjectId | string };
  /** Files in storage to attach (read by the worker when sending). */
  attachments?: EmailJobData['attachments'];
  /** Reply-To address (kept only in the job, like the props). */
  replyTo?: string;
}

/**
 * The ONE way to send an email: checks props, writes an `emailLogs` row (queued) and enqueues the
 * job. The worker renders and sends it, with retries.
 */
export async function sendEmail<N extends TemplateName>(
  input: SendEmailInput<N>,
  enqueue: typeof enqueueEmail = enqueueEmail,
): Promise<{ emailLogId: string; jobId: string }> {
  const template = templateFor(input.template);
  const props = template.propsSchema.parse(input.props);
  const to = emailSchema.parse(input.to);

  const log = await EmailLogModel.create({
    template: input.template,
    to,
    subject: template.subject(props),
    status: 'queued',
    attempts: 0,
    ...(input.related ? { relatedType: input.related.type, relatedId: input.related.id } : {}),
  });
  const emailLogId = log._id.toString();

  try {
    // jobId = log id, so the same email can never be queued twice.
    const jobId = await enqueue(
      {
        emailLogId,
        props,
        ...(input.replyTo ? { replyTo: emailSchema.parse(input.replyTo) } : {}),
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      },
      { jobId: `email-${emailLogId}` },
    );
    return { emailLogId, jobId };
  } catch (error) {
    await EmailLogModel.updateOne(
      { _id: log._id },
      { status: 'failed', error: 'could not be queued (Redis unavailable?)' },
    );
    throw error;
  }
}
