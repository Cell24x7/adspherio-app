/**
 * The AI note on an ad in review (AIA-04, plan 16 A11, A12): the verdict, the flags with their
 * reasons, and a clear "you decide". Only a hint: the reviewer decides as before. The summary is
 * labelled as AI text written from the advertiser's own content (it can repeat what the ad or
 * the page says), and the note says it is based on what AdspherioBot saw.
 */
import type { AiReviewInfo, AiReviewVerdict } from '@adspherio/shared';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert } from '@/components/ui/feedback';
import { SuggestionBadge, TestModeBadge } from '@/features/ai/AiBits';
import { AI_VERDICT_LABELS, aiCategoryLabel } from '@/lib/ai';
import { formatDateTime } from '@/lib/format';

/** Verdict with an icon and words (colour is never the only signal). */
export function AiVerdictBadge({ verdict }: { verdict: AiReviewVerdict }) {
  const attention = verdict === 'needs_attention';
  return (
    <Badge variant={attention ? 'warning' : 'success'}>
      {attention ? (
        <AlertTriangle className="size-3" aria-hidden />
      ) : (
        <CheckCircle2 className="size-3" aria-hidden />
      )}
      {AI_VERDICT_LABELS[verdict]}
    </Badge>
  );
}

export function AiReviewNote({ note }: { note: AiReviewInfo }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>AI note</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <SuggestionBadge>AI suggestion — you decide</SuggestionBadge>
          {note.testMode ? <TestModeBadge /> : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">AI verdict:</span>
          <AiVerdictBadge verdict={note.verdict} />
        </p>
        {note.current ? null : (
          <Alert tone="warning">
            This note is about an earlier version of the ad. Check the version waiting for review
            yourself.
          </Alert>
        )}
        {note.summary ? (
          <div className="space-y-1">
            <h3 className="text-xs font-medium text-muted-foreground">
              AI text, written from the advertiser’s own content
            </h3>
            <p>{note.summary}</p>
          </div>
        ) : null}
        {note.flags.length ? (
          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold text-brand-navy">
              Flags ({note.flags.length.toString()})
            </h3>
            <ul className="space-y-2">
              {note.flags.map((flag, index) => (
                <li
                  key={`${flag.category}-${index.toString()}`}
                  className="rounded-control border p-2"
                >
                  <p className="font-medium">
                    {aiCategoryLabel(flag.category)}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({flag.source === 'rule' ? 'found by our rule check' : 'found by the AI'})
                    </span>
                  </p>
                  <p className="text-muted-foreground">{flag.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-muted-foreground">No flags.</p>
        )}
        <p className="text-xs text-muted-foreground">
          Based on the ad and on what AdspherioBot saw on the landing page when the note was made;
          the page may show other visitors something else. Open it yourself.
        </p>
        <p className="text-xs text-muted-foreground">
          Made {formatDateTime(note.at)} (India time). The AI can be wrong; approve or reject on
          your own judgement.
        </p>
      </CardContent>
    </Card>
  );
}
