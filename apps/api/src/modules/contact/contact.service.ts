/**
 * Contact form on adspherio.com (plan 08, website plan C2): store the message, email the support
 * inbox, and let admins work through the list.
 */
import {
  buildPageMeta,
  type ContactMessageItem,
  type ContactMessageRequest,
  type ContactMessageStatus,
  type contactMessageRequestSchema,
} from '@adspherio/shared';
import { Types } from 'mongoose';
import type { z } from 'zod';

import { env } from '@/config/env';
import { badRequest, notFound } from '@/lib/errors';
import type { RequestContext } from '@/lib/requestContext';
import { verifyTurnstile } from '@/lib/turnstile';
import { audit } from '@/modules/audit/audit.service';
import { sendEmail } from '@/modules/email/email.service';

import { ContactMessageModel, type ContactMessage } from './contactMessage.model';

type ContactInput = z.output<typeof contactMessageRequestSchema>;

/** Outside services, swappable in tests. */
export const contactDeps = {
  turnstileSecret: (): string | undefined => env.TURNSTILE_SECRET_KEY,
  fetch: (input: string | URL | Request, init?: RequestInit) => fetch(input, init),
};

const RECEIVED_AT = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});

/** True when the hidden spam-trap field has a value (a bot filled every field). */
export function isHoneypotFilled(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const value = (body as Record<string, unknown>).website;
  return typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null;
}

/**
 * A no-JavaScript form post sends `cf-turnstile-response`, `consent=on` and empty optional
 * fields; this turns it into the JSON shape. Unknown fields stay, so the schema refuses them.
 */
export function normaliseFormPost(body: Record<string, unknown>): ContactMessageRequest {
  const { 'cf-turnstile-response': token, consent, phone, ...rest } = body;
  return {
    ...(rest as Omit<ContactMessageRequest, 'consent'>),
    ...(typeof phone === 'string' && phone.trim() !== '' ? { phone } : {}),
    ...(typeof token === 'string' && token !== '' ? { turnstileToken: token } : {}),
    consent: (consent === 'on' || consent === 'true' || consent === true) as true,
  };
}

/** Checks Turnstile, stores the message and emails support. */
export async function submitContactMessage(
  input: ContactInput,
  ctx: RequestContext,
  now = new Date(),
): Promise<void> {
  const check = await verifyTurnstile(input.turnstileToken, ctx.ip, {
    secret: contactDeps.turnstileSecret(),
    fetch: contactDeps.fetch,
  });
  if (check === 'failed') {
    throw badRequest('We could not check that you are a person. Please try again', [
      { path: 'turnstileToken', message: 'Please complete the check' },
    ]);
  }
  const message = await ContactMessageModel.create({
    name: input.name,
    email: input.email,
    ...(input.phone ? { phone: input.phone } : {}),
    role: input.role,
    topic: input.topic,
    message: input.message,
    ipHash: ctx.ipHash,
    userAgent: ctx.userAgent,
    status: 'new',
  });
  await sendEmail({
    template: 'contact_message',
    to: env.SUPPORT_EMAIL,
    replyTo: input.email,
    props: {
      name: input.name,
      email: input.email,
      phone: input.phone ?? null,
      role: input.role,
      topic: input.topic,
      message: input.message,
      receivedAt: RECEIVED_AT.format(now),
      adminUrl: `${env.WEB_APP_URL}/admin/messages`,
    },
    related: { type: 'contact_message', id: message._id },
  });
}

// --- Admin ---

export interface ContactMessageFilter {
  page: number;
  limit: number;
  status?: ContactMessageStatus | undefined;
}

type Row = Omit<ContactMessage, 'handledBy'> & {
  handledBy?: { name: string; email: string } | Types.ObjectId | null;
};

function toItem(row: Row): ContactMessageItem {
  const by = row.handledBy;
  return {
    id: row._id.toString(),
    name: row.name,
    email: row.email,
    phone: row.phone ?? null,
    role: row.role,
    topic: row.topic,
    message: row.message,
    status: row.status,
    handledAt: row.handledAt?.toISOString() ?? null,
    handledBy: by && !(by instanceof Types.ObjectId) ? { name: by.name, email: by.email } : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listContactMessages(filter: ContactMessageFilter) {
  const query = filter.status ? { status: filter.status } : {};
  const [rows, total] = await Promise.all([
    ContactMessageModel.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((filter.page - 1) * filter.limit)
      .limit(filter.limit)
      .populate('handledBy', 'name email')
      .lean<Row[]>(),
    ContactMessageModel.countDocuments(query),
  ]);
  return { items: rows.map(toItem), meta: buildPageMeta(filter.page, filter.limit, total) };
}

export async function markContactMessageHandled(
  id: string,
  ctx: RequestContext,
  now = new Date(),
): Promise<ContactMessageItem> {
  const before = await ContactMessageModel.findById(id).lean<Row>();
  if (!before) throw notFound('Message not found');
  if (before.status !== 'handled') {
    await ContactMessageModel.updateOne(
      { _id: before._id },
      { $set: { status: 'handled', handledAt: now, handledBy: ctx.actorId } },
    );
    await audit(ctx, {
      action: 'contact_message.handled',
      targetType: 'contact_message',
      targetId: before._id,
      before: { status: before.status },
      after: { status: 'handled' },
    });
  }
  const row = await ContactMessageModel.findById(id)
    .populate('handledBy', 'name email')
    .lean<Row>();
  return toItem(row!);
}

export async function deleteContactMessage(id: string, ctx: RequestContext): Promise<void> {
  const row = await ContactMessageModel.findById(id).lean<Row>();
  if (!row) throw notFound('Message not found');
  await ContactMessageModel.deleteOne({ _id: row._id });
  await audit(ctx, {
    action: 'contact_message.delete',
    targetType: 'contact_message',
    targetId: row._id,
    before: { status: row.status, topic: row.topic },
    note: `Message from ${row.email}`,
  });
}
