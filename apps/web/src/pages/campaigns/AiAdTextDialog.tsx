/**
 * "Write with AI" in the ad editor (AIA-02, plan 16 A9, A12): product, offer, language and the
 * landing page go in; 3–5 options come back as cards. Native and video options fill the form with
 * "Use this" (the advertiser can still edit everything); banner options are text for the image,
 * with a copy button. Nothing is saved by the AI.
 */
import {
  AI_TEXT_LIMITS,
  aiAdTextRequestSchema,
  type AdFormat,
  type AiAdTextAnswer,
  type AiAdTextOption,
  type AiAdTextRequest,
  type AiLanguage,
  type AiStatus,
} from '@adspherio/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useCopy } from '@/components/ui/code-block';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { AiProblem, SuggestionBadge, TestModeBadge } from '@/features/ai/AiBits';
import { AI_LANGUAGE_OPTIONS, aiKeys, aiLeftText, aiUsedUp } from '@/lib/ai';
import { ApiError, apiRequest } from '@/lib/api/client';

export type AiFillOption = Extract<AiAdTextOption, { format: 'native' | 'video' }>;

export interface AiAdTextDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  format: AdFormat;
  /** The landing page typed in the ad editor (used when it is a full https address). */
  landingUrl: string;
  categorySlug: string | undefined;
  status: AiStatus | undefined;
  /** "Use this": fills the editor's fields (native and video only). */
  onUse: (option: AiFillOption) => void;
}

const FIELDS = ['product', 'offer', 'landingUrl'] as const;
type Field = (typeof FIELDS)[number];

const isFullUrl = (url: string) => /^https:\/\/[^\s/]+\.[^\s]+/.test(url.trim());

/** Checks the inputs with the shared request schema's fields; field → message. */
function checkInputs(values: Record<Field, string>): Partial<Record<Field, string>> {
  const shape = aiAdTextRequestSchema.shape;
  const errors: Partial<Record<Field, string>> = {};
  const product = shape.product.safeParse(values.product);
  if (!product.success)
    errors.product =
      values.product.trim().length < 2
        ? 'Describe the product or service'
        : `Use at most ${AI_TEXT_LIMITS.product.toString()} characters`;
  if (values.offer.trim() && !shape.offer.safeParse(values.offer).success)
    errors.offer = `Use at most ${AI_TEXT_LIMITS.offer.toString()} characters`;
  if (values.landingUrl.trim() && !shape.landingUrl.safeParse(values.landingUrl).success)
    errors.landingUrl = 'Enter a full https:// address, or leave it empty';
  return errors;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopy();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-label={copied ? `${label}: copied` : label}
      onClick={() =>
        void copy(text).catch(() => toast.error('Could not copy. Select the text and copy it.'))
      }
    >
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  );
}

function OptionCard({
  option,
  index,
  lang,
  onUse,
}: {
  option: AiAdTextOption;
  index: number;
  lang: string;
  onUse: (option: AiFillOption) => void;
}) {
  const number = `Option ${(index + 1).toString()}`;
  return (
    <li className="space-y-3 rounded-control border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-brand-navy">{number}</h4>
        <SuggestionBadge />
      </div>
      <dl className="space-y-1.5 text-sm" lang={lang}>
        {option.format === 'native' ? (
          <>
            <div>
              <dt className="text-xs text-muted-foreground">Headline</dt>
              <dd className="font-medium">{option.headline}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Text</dt>
              <dd>{option.body}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Button</dt>
              <dd lang="en">{option.ctaLabel}</dd>
            </div>
          </>
        ) : option.format === 'video' ? (
          <>
            <div>
              <dt className="text-xs text-muted-foreground">Description</dt>
              <dd className="font-medium">{option.title}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Button text</dt>
              <dd>{option.ctaText}</dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt className="text-xs text-muted-foreground">Big text on the image</dt>
              <dd className="font-medium">{option.headline}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Short line</dt>
              <dd>{option.line}</dd>
            </div>
          </>
        )}
      </dl>
      {option.format === 'banner' ? (
        <CopyButton
          text={`${option.headline}\n${option.line}`}
          label={`Copy the text of ${number.toLowerCase()}`}
        />
      ) : (
        <Button
          type="button"
          size="sm"
          aria-label={`Use ${number.toLowerCase()}`}
          onClick={() => onUse(option)}
        >
          Use this
        </Button>
      )}
    </li>
  );
}

function Answer({
  answer,
  onUse,
}: {
  answer: AiAdTextAnswer;
  onUse: (option: AiFillOption) => void;
}) {
  if (answer.result === 'no_suggestion' || answer.options.length === 0)
    return (
      <Alert tone="warning" title="No suggestion this time">
        {answer.message ?? 'Try describing the product differently, or write the ad yourself.'}
      </Alert>
    );
  const banner = answer.format === 'banner';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base">
          {banner ? 'Text for your image' : `${answer.options.length.toString()} suggestions`}
        </h3>
        {answer.testMode ? <TestModeBadge /> : null}
      </div>
      {answer.testMode && answer.message ? (
        <p className="text-sm text-muted-foreground">{answer.message}</p>
      ) : null}
      {banner ? (
        <p className="text-sm text-muted-foreground">
          The AI does not make images. Put this text on your banner image yourself, then upload it.
        </p>
      ) : null}
      <ul className="grid gap-3 sm:grid-cols-2">
        {answer.options.map((option, index) => (
          <OptionCard
            key={`${answer.format}-${index.toString()}`}
            option={option}
            index={index}
            lang={answer.language === 'hi' ? 'hi' : 'en'}
            onUse={onUse}
          />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {answer.landingPageUsed ? 'Written with the text of your landing page. ' : ''}
        {answer.dropped > 0
          ? `${answer.dropped.toString()} more ${answer.dropped === 1 ? 'option was' : 'options were'} left out because ${answer.dropped === 1 ? 'it' : 'they'} did not pass our ad checks.`
          : ''}
      </p>
    </div>
  );
}

/** The dialog; mount it only while open so every opening starts fresh. */
export function AiAdTextDialog(props: AiAdTextDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        {props.open ? <AiAdTextForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AiAdTextForm({
  campaignId,
  format,
  landingUrl,
  categorySlug,
  status,
  onUse,
  onOpenChange,
}: AiAdTextDialogProps) {
  const client = useQueryClient();
  const [values, setValues] = useState<Record<Field, string>>({
    product: '',
    offer: '',
    landingUrl: isFullUrl(landingUrl) ? landingUrl.trim() : '',
  });
  const [language, setLanguage] = useState<AiLanguage>('en');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const write = useMutation({
    mutationFn: (body: AiAdTextRequest) =>
      apiRequest<AiAdTextAnswer>('/advertiser/ai/ad-text', { method: 'POST', body }),
    meta: { silent: true },
    onError: (error) => {
      if (error instanceof ApiError && error.details.length)
        setErrors(
          Object.fromEntries(
            error.details
              .filter((detail) => (FIELDS as readonly string[]).includes(detail.path))
              .map((detail) => [detail.path, detail.message]),
          ),
        );
    },
    onSettled: () => void client.invalidateQueries({ queryKey: aiKeys.status }),
  });
  const usedUp = aiUsedUp(status);
  const set = (field: Field) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [field]: event.target.value }));

  function submit() {
    const found = checkInputs(values);
    setErrors(found);
    if (Object.keys(found).length) return;
    write.mutate({
      campaignId,
      format,
      language,
      product: values.product.trim(),
      ...(values.offer.trim() ? { offer: values.offer.trim() } : {}),
      ...(values.landingUrl.trim() ? { landingUrl: values.landingUrl.trim() } : {}),
      ...(categorySlug ? { categorySlug } : {}),
    });
  }

  const describedBy = (field: Field, hint?: string) =>
    [hint, errors[field] ? `ai-text-${field}-error` : null].filter(Boolean).join(' ') || undefined;
  const fieldError = (field: Field) =>
    errors[field] ? (
      <p id={`ai-text-${field}-error`} className="text-sm text-destructive">
        {errors[field]}
      </p>
    ) : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Write with AI</DialogTitle>
        <DialogDescription>
          {format === 'banner'
            ? 'Get ideas for the text on your banner image. You make the image yourself.'
            : 'Get a few ideas for the ad text. Pick one, then change anything you like.'}
        </DialogDescription>
      </DialogHeader>
      <Alert tone="info">
        These are suggestions. Check every claim (prices, discounts, results) before you save: you
        are responsible for what the ad says.
      </Alert>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="ai-text-product">Product or service</Label>
          <Textarea
            id="ai-text-product"
            rows={2}
            value={values.product}
            onChange={set('product')}
            maxLength={AI_TEXT_LIMITS.product}
            placeholder="For example: home-made sweets, delivered in Pune"
            aria-invalid={errors.product ? true : undefined}
            aria-describedby={describedBy('product')}
          />
          {fieldError('product')}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ai-text-offer">
              Offer <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="ai-text-offer"
              value={values.offer}
              onChange={set('offer')}
              maxLength={AI_TEXT_LIMITS.offer}
              placeholder="For example: 20% off till Sunday"
              aria-invalid={errors.offer ? true : undefined}
              aria-describedby={describedBy('offer')}
            />
            {fieldError('offer')}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai-text-landing">
              Landing page <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="ai-text-landing"
              type="url"
              value={values.landingUrl}
              onChange={set('landingUrl')}
              placeholder="https://www.example.com/offer"
              aria-invalid={errors.landingUrl ? true : undefined}
              aria-describedby={describedBy('landingUrl', 'ai-text-landing-hint')}
            />
            <p id="ai-text-landing-hint" className="text-xs text-muted-foreground">
              We read the page to write better text. Empty: the campaign’s newest ad’s page.
            </p>
            {fieldError('landingUrl')}
          </div>
        </div>
        <div className="space-y-2">
          <Label id="ai-text-language-label">Language</Label>
          <RadioGroup
            aria-labelledby="ai-text-language-label"
            value={language}
            onValueChange={(value: AiLanguage) => setLanguage(value)}
            className="flex flex-wrap gap-2"
          >
            {AI_LANGUAGE_OPTIONS.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-center gap-2 rounded-control border px-3 py-2 text-sm"
              >
                <RadioGroupItem value={option.value} />
                {option.label}
              </label>
            ))}
          </RadioGroup>
        </div>
        {usedUp && status ? (
          <Alert tone="warning" title="Limit reached">
            You have used today’s {status.dailyLimit.toString()} AI suggestions. Try again tomorrow,
            or write the ad yourself.
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={write.isPending || usedUp}>
            {write.isPending ? 'Writing…' : write.data ? 'Write new options' : 'Write options'}
          </Button>
          {status ? (
            <span className="text-xs text-muted-foreground">{aiLeftText(status)}</span>
          ) : null}
          {status?.testMode ? <TestModeBadge /> : null}
        </div>
      </form>
      <section
        aria-label="Suggestions"
        aria-live="polite"
        aria-busy={write.isPending}
        className="min-h-6 space-y-3"
      >
        {write.isPending ? (
          <p className="text-sm text-muted-foreground">Writing options… this can take a while.</p>
        ) : write.isError ? (
          <AiProblem error={write.error} fallback="You can still write the ad yourself." />
        ) : write.data ? (
          <Answer
            answer={write.data}
            onUse={(option) => {
              onUse(option);
              onOpenChange(false);
            }}
          />
        ) : null}
      </section>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
