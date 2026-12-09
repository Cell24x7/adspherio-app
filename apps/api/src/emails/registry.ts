import type { ReactElement } from 'react';
import type { z } from 'zod';

import type { Brand } from './brand';
import * as accountExists from './templates/AccountExists';
import * as adminInvite from './templates/AdminInvite';
import * as contactMessage from './templates/ContactMessage';
import * as emailChange from './templates/EmailChange';
import * as notification from './templates/Notification';
import * as passwordReset from './templates/PasswordReset';
import * as paymentReceipt from './templates/PaymentReceipt';
import * as testEmail from './templates/TestEmail';
import * as verifyEmail from './templates/VerifyEmail';

/** What every template module exports. */
export interface TemplateDefinition<S extends z.ZodType> {
  propsSchema: S;
  subject: (props: z.infer<S>) => string;
  Component: (props: z.infer<S> & { brand: Brand }) => ReactElement;
}

const define = <S extends z.ZodType>(definition: TemplateDefinition<S>) => definition;

/** Template name → definition. WAL and PAY add invoices and statements. */
export const templates = {
  test: define({
    propsSchema: testEmail.propsSchema,
    subject: testEmail.subject,
    Component: testEmail.TestEmail,
  }),
  verify_email: define({
    propsSchema: verifyEmail.propsSchema,
    subject: verifyEmail.subject,
    Component: verifyEmail.VerifyEmail,
  }),
  password_reset: define({
    propsSchema: passwordReset.propsSchema,
    subject: passwordReset.subject,
    Component: passwordReset.PasswordReset,
  }),
  email_change: define({
    propsSchema: emailChange.propsSchema,
    subject: emailChange.subject,
    Component: emailChange.EmailChange,
  }),
  account_exists: define({
    propsSchema: accountExists.propsSchema,
    subject: accountExists.subject,
    Component: accountExists.AccountExists,
  }),
  admin_invite: define({
    propsSchema: adminInvite.propsSchema,
    subject: adminInvite.subject,
    Component: adminInvite.AdminInvite,
  }),
  payment_receipt: define({
    propsSchema: paymentReceipt.propsSchema,
    subject: paymentReceipt.subject,
    Component: paymentReceipt.PaymentReceipt,
  }),
  notification: define({
    propsSchema: notification.propsSchema,
    subject: notification.subject,
    Component: notification.NotificationEmail,
  }),
  contact_message: define({
    propsSchema: contactMessage.propsSchema,
    subject: contactMessage.subject,
    Component: contactMessage.ContactMessage,
  }),
} as const;

export type TemplateName = keyof typeof templates;
export type TemplateProps<N extends TemplateName> = z.infer<(typeof templates)[N]['propsSchema']>;

export const TEMPLATE_NAMES = Object.keys(templates) as TemplateName[];

export function isTemplateName(name: string): name is TemplateName {
  return Object.hasOwn(templates, name);
}

/** A template with its props widened (the registry is a union; props are checked by the schema). */
export interface AnyTemplate {
  propsSchema: { parse: (input: unknown) => Record<string, unknown> };
  subject: (props: Record<string, unknown>) => string;
  Component: (props: Record<string, unknown>) => ReactElement;
}

export function templateFor(name: TemplateName): AnyTemplate {
  return templates[name] as unknown as AnyTemplate;
}
