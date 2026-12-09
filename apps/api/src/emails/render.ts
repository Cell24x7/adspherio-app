import { render, toPlainText } from '@react-email/render';
import { createElement } from 'react';

import type { Brand } from './brand';
import { templateFor, type TemplateName, type TemplateProps } from './registry';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Validates props, then renders the subject, HTML and plain text (made from the HTML). */
export async function renderEmail<N extends TemplateName>(
  name: N,
  props: TemplateProps<N>,
  brand: Brand,
): Promise<RenderedEmail> {
  const template = templateFor(name);
  const parsed = template.propsSchema.parse(props);
  const html = await render(createElement(template.Component, { ...parsed, brand }));
  return { subject: template.subject(parsed), html, text: toPlainText(html) };
}
