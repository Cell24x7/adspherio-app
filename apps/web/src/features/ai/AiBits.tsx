/** Small pieces every AI screen shares (plan 16 A12): the suggestion label and the problem box. */
import { FlaskConical, Sparkles } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/feedback';
import { aiErrorInfo } from '@/lib/ai';

/** Every AI output carries this label: it is a suggestion, never a decision. */
export function SuggestionBadge({ children = 'AI suggestion' }: { children?: string }) {
  return (
    <Badge variant="info">
      <Sparkles className="size-3" aria-hidden />
      {children}
    </Badge>
  );
}

/** Shown while the API has no Anthropic key: fixed sample answers. */
export function TestModeBadge() {
  return (
    <Badge variant="warning" title="Fixed sample answers, not written by the AI">
      <FlaskConical className="size-3" aria-hidden />
      Test mode
    </Badge>
  );
}

/** A failed AI request in plain words, with what to do next. */
export function AiProblem({ error, fallback }: { error: unknown; fallback: string }) {
  const info = aiErrorInfo(error);
  return (
    <Alert tone={info.title === 'Check the details' ? 'error' : 'warning'} title={info.title}>
      <p>{info.message}</p>
      <p className="mt-1">{fallback}</p>
    </Alert>
  );
}
