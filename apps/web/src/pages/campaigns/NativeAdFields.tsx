/**
 * The native part of the ad editor (NAT-01, plan 14 N2–N4): headline, text and brand with live
 * counters (in characters, as the API counts them), the button, and three images with their size
 * rules checked before upload. The live preview shows all three layouts.
 */
import {
  NATIVE_CTAS,
  NATIVE_IMAGE_RULES,
  NATIVE_TEXT_LIMITS,
  nativeCtaLabel,
  type CampaignLimits,
  type NativeCtaKey,
  type NativeImageKind,
} from '@adspherio/shared';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FileUpload } from '@/components/ui/file-upload';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  checkNativeImage,
  kb,
  nativeLength,
  nativeSizeRule,
  sampleImage,
  type NativeDraft,
  type NativeImageChoice,
  type NativeTextField as TextField,
} from '@/lib/native';
import { cn } from '@/lib/utils';

import { NativePreview } from './NativePreview';

function ErrorText({ id, children }: { id: string; children: string | undefined }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function NativeTextField({
  field,
  label,
  hint,
  value,
  onChange,
  error,
  multiline,
}: {
  field: TextField;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
  multiline?: boolean;
}) {
  const id = `native-${field}`;
  const { max } = NATIVE_TEXT_LIMITS[field];
  const length = nativeLength(value);
  const over = length - max;
  const describedBy = [`${id}-hint`, `${id}-count`, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ');
  const props = {
    id,
    value,
    'aria-invalid': error || over > 0 ? true : undefined,
    'aria-describedby': describedBy,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? <Textarea {...props} rows={2} /> : <Input {...props} />}
      <div className="flex flex-wrap justify-between gap-x-3 text-xs">
        <span id={`${id}-hint`} className="text-muted-foreground">
          {hint}
        </span>
        <span
          id={`${id}-count`}
          className={cn(
            'tabular-nums',
            over > 0 ? 'font-medium text-destructive' : 'text-muted-foreground',
          )}
        >
          {length.toString()} of {max.toString()} characters
          {over > 0 ? `: ${over.toString()} too many` : ''}
        </span>
      </div>
      {/* Read out once when the text gets too long, not on every key. */}
      <span className="sr-only" aria-live="polite">
        {over > 0 ? `${label}: too long` : ''}
      </span>
      <ErrorText id={`${id}-error`}>{error}</ErrorText>
    </div>
  );
}

function NativeImageSlot({
  kind,
  value,
  onChange,
  error,
  maxBytes,
}: {
  kind: NativeImageKind;
  value: NativeImageChoice | undefined;
  onChange: (value: NativeImageChoice | undefined) => void;
  error: string | undefined;
  maxBytes: number | undefined;
}) {
  const rule = NATIVE_IMAGE_RULES[kind];
  const [replacing, setReplacing] = useState(false);
  const lastSize = useRef<{ width: number; height: number } | null>(null);
  const errorId = `native-${kind}-error`;
  const hint = `${nativeSizeRule(kind)}. JPG, PNG or WebP${maxBytes ? `, up to ${kb(maxBytes)}` : ''}. No GIFs or animation.`;
  return (
    <div className="min-w-0 space-y-2 rounded-control border p-3">
      <p className="text-sm font-medium">
        {rule.label}
        {rule.required ? null : (
          <span className="ml-1 font-normal text-muted-foreground">(optional)</span>
        )}
      </p>
      {value && !replacing ? (
        <div className="flex flex-wrap items-center gap-3">
          <img
            src={value.url}
            alt=""
            className="h-16 w-auto max-w-32 rounded-md border bg-muted/40 object-contain"
          />
          <span className="text-xs text-muted-foreground">
            {value.width}×{value.height} · {kb(value.bytes)}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReplacing(true)}
            aria-label={`Replace the ${rule.label.toLowerCase()}`}
          >
            Replace
          </Button>
          {rule.required ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onChange(undefined)}
              aria-label={`Remove the ${rule.label.toLowerCase()}`}
            >
              Remove
            </Button>
          )}
        </div>
      ) : (
        <FileUpload
          purpose="creative_image"
          label={`Drop the ${rule.label.toLowerCase()} here, or click to choose`}
          hint={hint}
          describedBy={error ? errorId : undefined}
          validate={async (file) => {
            const checked = await checkNativeImage(kind, file, maxBytes);
            if ('error' in checked) return checked.error;
            lastSize.current = checked;
            return null;
          }}
          onUploaded={(file) => {
            onChange({
              key: file.key,
              url: file.url ?? '',
              bytes: file.size,
              width: lastSize.current?.width ?? 0,
              height: lastSize.current?.height ?? 0,
            });
            setReplacing(false);
          }}
          onCleared={() => onChange(undefined)}
        />
      )}
      <ErrorText id={errorId}>{error}</ErrorText>
    </div>
  );
}

const PLACEHOLDER = {
  image: sampleImage(600, 314, '#64748b', 'Main image'),
  square: sampleImage(300, 300, '#64748b', 'Square'),
  logo: sampleImage(96, 96, '#64748b', 'Logo'),
};

/** The native fields of the ad editor and the live preview. */
export function NativeAdFields({
  value,
  onChange,
  errors,
  limits,
}: {
  value: NativeDraft;
  onChange: (value: NativeDraft) => void;
  errors: Record<string, string>;
  limits: CampaignLimits | undefined;
}) {
  const set = (patch: Partial<NativeDraft>) => onChange({ ...value, ...patch });
  const ctaError = errors['native.ctaKey'];
  return (
    <div className="space-y-5">
      <NativeTextField
        field="headline"
        label="Headline"
        hint="The main line, and the image description for screen readers."
        value={value.headline}
        onChange={(headline) => set({ headline })}
        error={errors['native.headline']}
      />
      <NativeTextField
        field="body"
        label="Text"
        hint="One or two short sentences."
        value={value.body}
        onChange={(body) => set({ body })}
        error={errors['native.body']}
        multiline
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <NativeTextField
          field="brandName"
          label="Brand name"
          hint="Shown next to your logo."
          value={value.brandName}
          onChange={(brandName) => set({ brandName })}
          error={errors['native.brandName']}
        />
        <div className="space-y-1.5">
          <Label htmlFor="native-cta">Button</Label>
          <Select
            value={value.ctaKey}
            onValueChange={(ctaKey) => set({ ctaKey: ctaKey as NativeCtaKey })}
          >
            <SelectTrigger
              id="native-cta"
              aria-invalid={ctaError ? true : undefined}
              aria-describedby={ctaError ? 'native-cta-error' : undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NATIVE_CTAS.map((cta) => (
                <SelectItem key={cta.key} value={cta.key}>
                  {cta.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ErrorText id="native-cta-error">{ctaError}</ErrorText>
        </div>
      </div>
      <div className="grid gap-3">
        <NativeImageSlot
          kind="image"
          value={value.image}
          onChange={(image) => set({ image })}
          error={errors['native.imageKey']}
          maxBytes={limits?.nativeImageMaxBytes}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <NativeImageSlot
            kind="logo"
            value={value.logo}
            onChange={(logo) => set({ logo })}
            error={errors['native.logoKey']}
            maxBytes={limits?.nativeImageMaxBytes}
          />
          <NativeImageSlot
            kind="squareImage"
            value={value.squareImage}
            onChange={(squareImage) => set({ squareImage })}
            error={errors['native.squareImageKey']}
            maxBytes={limits?.nativeImageMaxBytes}
          />
        </div>
      </div>
      <section className="space-y-2" aria-labelledby="native-preview-heading">
        <h3 id="native-preview-heading" className="text-base">
          Preview
        </h3>
        <NativePreview
          ad={{
            headline: value.headline.trim() || 'Your headline',
            body: value.body.trim() || 'Your text',
            brandName: value.brandName.trim() || 'Your brand',
            ctaLabel: nativeCtaLabel(value.ctaKey),
            imageUrl: value.image?.url || PLACEHOLDER.image,
            squareUrl: value.squareImage?.url || (value.image ? null : PLACEHOLDER.square),
            logoUrl: value.logo?.url || PLACEHOLDER.logo,
          }}
        />
      </section>
    </div>
  );
}
