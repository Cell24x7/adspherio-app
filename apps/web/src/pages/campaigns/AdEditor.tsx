import {
  AD_REJECTION_REASON_LABELS,
  getAdSize,
  type AdBannerInfo,
  type AdFormat,
  type AdInfo,
  type AdRequest,
  type CampaignLimits,
  type InventoryChannel,
  type SocialChannel,
} from '@adspherio/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox, MultiSelect } from '@/components/ui/combobox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Alert } from '@/components/ui/feedback';
import { FileUpload } from '@/components/ui/file-upload';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { aiAvailable, useAiStatus } from '@/lib/ai';
import { ApiError, apiRequest } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import {
  AD_SIZE_OPTIONS,
  WEB_AD_SIZE_OPTIONS,
  appOnlySizes,
  campaignKeys,
  useCampaignLimits,
} from '@/lib/campaigns';
import { nativeDraftErrors, nativeDraftFrom, nativeDraftInput } from '@/lib/native';
import { SOCIAL_SIZE_HINTS, socialSizeKeys } from '@/lib/social';
import { useCategories } from '@/lib/sites';

import { BannerPreview, VideoPreview } from './AdPreview';
import { AiAdTextDialog, type AiFillOption } from './AiAdTextDialog';
import { NativeAdFields } from './NativeAdFields';

interface FileChoice {
  key: string;
  url: string;
  bytes: number;
}

/** Width and height of an image file, read in the browser before upload. */
async function readImageSize(file: File): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('The image could not be read'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Length of a video file in seconds, read in the browser before upload. */
async function readVideoSeconds(file: File): Promise<number | null> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () =>
        resolve(Number.isFinite(video.duration) ? video.duration : null);
      video.onerror = () => resolve(null);
      video.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Label with an "(optional)" note. */
function OptionalLabel({
  optional,
  children,
  ...props
}: React.ComponentProps<typeof Label> & { optional?: boolean }) {
  return (
    <Label {...props}>
      {children}
      {optional ? <span className="ml-1 font-normal text-muted-foreground">(optional)</span> : null}
    </Label>
  );
}

const kb = (bytes: number) => `${Math.round(bytes / 1024).toString()} KB`;

function bannerCheck(sizeKey: string, limits: CampaignLimits | undefined) {
  return async (file: File) => {
    const size = getAdSize(sizeKey);
    if (!size) return 'Choose a size first';
    if (limits && file.size > limits.bannerMaxBytes)
      return `The image is ${kb(file.size)}. The limit is ${kb(limits.bannerMaxBytes)}.`;
    try {
      const actual = await readImageSize(file);
      if (actual.width !== size.width || actual.height !== size.height)
        return `This image is ${actual.width.toString()}×${actual.height.toString()}. It must be exactly ${size.width.toString()}×${size.height.toString()}.`;
    } catch {
      return 'The image could not be read';
    }
    return null;
  };
}

function BannerSlot({
  sizeKey,
  current,
  limits,
  onChange,
}: {
  sizeKey: string;
  current: FileChoice | undefined;
  limits: CampaignLimits | undefined;
  onChange: (choice: FileChoice | undefined) => void;
}) {
  const size = getAdSize(sizeKey);
  const [replacing, setReplacing] = useState(false);
  if (!size) return null;
  const preview: AdBannerInfo | null = current
    ? {
        size: sizeKey,
        width: size.width,
        height: size.height,
        key: current.key,
        url: current.url,
        mime: '',
        bytes: current.bytes,
      }
    : null;
  return (
    <div className="min-w-0 space-y-2 rounded-control border p-3">
      <p className="text-sm font-medium">
        {size.width}×{size.height} {size.name}
      </p>
      {preview && !replacing ? (
        <div className="space-y-2">
          <BannerPreview banner={preview} />
          <Button type="button" variant="outline" size="sm" onClick={() => setReplacing(true)}>
            Replace image
          </Button>
        </div>
      ) : (
        <FileUpload
          purpose="creative_image"
          validate={bannerCheck(sizeKey, limits)}
          hint={`Exactly ${size.width.toString()}×${size.height.toString()} pixels. JPG, PNG, GIF or WebP${limits ? `, up to ${kb(limits.bannerMaxBytes)}` : ''}.`}
          onUploaded={(file) => {
            onChange({ key: file.key, url: file.url ?? '', bytes: file.size });
            setReplacing(false);
          }}
          onCleared={() => onChange(undefined)}
        />
      )}
    </div>
  );
}

export interface AdEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaignId: string;
  format: AdFormat;
  /** Editing an existing ad; empty = new ad. */
  ad?: AdInfo | undefined;
  onSaved?: (ad: AdInfo) => void;
  /** Where the campaign shows (plan 15 R18), for the note on interstitial sizes. */
  channels?: readonly InventoryChannel[] | undefined;
  /** Instagram and Facebook or Google campaign (plan 17 S7): only the channel's sizes. */
  socialChannel?: SocialChannel | undefined;
}

/** Create or edit one ad (CRE-01 banner, CRE-02 video, CRE-03 re-review). */
export function AdEditor(props: AdEditorProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        {props.open ? <AdEditorForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function AdEditorForm({
  onOpenChange,
  campaignId,
  format,
  ad,
  onSaved,
  channels,
  socialChannel,
}: AdEditorProps) {
  const client = useQueryClient();
  const limits = useCampaignLimits().data;
  const categories = useCategories();
  // An approved ad's pending change is what the advertiser last sent.
  const source = ad?.pendingChange ?? ad;
  const [name, setName] = useState(ad?.name ?? '');
  const [landingUrl, setLandingUrl] = useState(source?.landingUrl ?? 'https://');
  const [addUtm, setAddUtm] = useState(true);
  const [appendClickId, setAppendClickId] = useState(ad?.appendClickId ?? true);
  const [categorySlug, setCategorySlug] = useState<string | undefined>(
    ad?.pendingChange?.categorySlug ?? ad?.categorySlug,
  );
  const [altText, setAltText] = useState(ad?.altText ?? '');
  const [policy, setPolicy] = useState(false);
  const [banners, setBanners] = useState<Record<string, FileChoice | undefined>>(() =>
    Object.fromEntries(
      (source?.banners ?? []).map((banner) => [
        banner.size,
        { key: banner.key, url: banner.url, bytes: banner.bytes },
      ]),
    ),
  );
  const [sizes, setSizes] = useState<string[]>(
    source?.banners.length ? source.banners.map((banner) => banner.size) : ['300x250'],
  );
  const [video, setVideo] = useState<FileChoice | undefined>(
    source?.video
      ? { key: source.video.key, url: source.video.url, bytes: source.video.bytes }
      : undefined,
  );
  const [skippable, setSkippable] = useState(source?.video?.skippable ?? true);
  const [ctaText, setCtaText] = useState(source?.video?.ctaText ?? '');
  const companionSource = source?.video?.companionBanner;
  const [companionSize, setCompanionSize] = useState<string | undefined>(companionSource?.size);
  const [companion, setCompanion] = useState<FileChoice | undefined>(
    companionSource
      ? { key: companionSource.key, url: companionSource.url, bytes: companionSource.bytes }
      : undefined,
  );
  const [native, setNative] = useState(() => nativeDraftFrom(source?.native));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const aiStatus = useAiStatus();
  const [aiOpen, setAiOpen] = useState(false);

  /** "Use this" in Write with AI: fills the texts; the advertiser checks and edits them. */
  function applySuggestion(option: AiFillOption) {
    if (option.format === 'native')
      setNative((current) => ({
        ...current,
        headline: option.headline,
        body: option.body,
        ctaKey: option.ctaKey,
      }));
    else {
      setAltText(option.title);
      setCtaText(option.ctaText);
    }
    toast.success('Suggestion filled in. Check it and change anything before you save.');
  }

  const approved = ad?.status === 'approved' || ad?.status === 'paused';
  const categoryOptions = (categories.data ?? []).map((category) => ({
    value: category.slug,
    label: category.sensitive ? `${category.name} (restricted)` : category.name,
  }));
  const chosen = categories.data?.find((category) => category.slug === categorySlug);

  async function save() {
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = 'Enter an ad name';
    if (!/^https:\/\/[^\s]+\.[^\s]+/.test(landingUrl.trim()))
      next.landingUrl = 'Enter a full https:// address';
    if (!categorySlug) next.categorySlug = 'Choose a category';
    if (!policy) next.policyAccepted = 'Accept the ad content policy';
    if (format === 'banner') {
      if (altText.trim().length < 2) next.altText = 'Describe the image';
      if (sizes.length === 0) next.banners = 'Choose at least one size';
      for (const size of sizes) if (!banners[size]) next.banners = `Upload the ${size} image`;
    } else if (format === 'native') {
      Object.assign(next, nativeDraftErrors(native));
    } else {
      if (!video) next.videoKey = 'Upload a video';
      if (companionSize && !companion)
        next.companion = 'Upload the backup image, or remove its size';
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const common = {
      name: name.trim(),
      landingUrl: landingUrl.trim(),
      addUtm,
      appendClickId,
      categorySlug: categorySlug!,
      policyAccepted: true as const,
    };
    const body: AdRequest =
      format === 'banner'
        ? {
            format: 'banner',
            ...common,
            altText: altText.trim(),
            banners: sizes.map((size) => ({ size, fileKey: banners[size]!.key })),
          }
        : format === 'native'
          ? { format: 'native', ...common, native: nativeDraftInput(native) }
          : {
              format: 'video',
              ...common,
              ...(altText.trim() ? { altText: altText.trim() } : {}),
              videoKey: video!.key,
              skippable,
              ...(ctaText.trim() ? { ctaText: ctaText.trim() } : {}),
              ...(companionSize && companion
                ? { companionBanner: { size: companionSize, fileKey: companion.key } }
                : {}),
            };
    setSaving(true);
    try {
      const saved = ad
        ? await apiRequest<AdInfo>(`/advertiser/ads/${ad.id}`, { method: 'PUT', body })
        : await apiRequest<AdInfo>(`/advertiser/campaigns/${campaignId}/ads`, {
            method: 'POST',
            body,
          });
      await Promise.all([
        client.invalidateQueries({ queryKey: campaignKeys.ads(campaignId) }),
        client.invalidateQueries({ queryKey: campaignKeys.one(campaignId) }),
      ]);
      toast.success(
        saved.pendingChange
          ? 'Change sent for review. The approved version keeps running.'
          : ad
            ? 'Ad saved'
            : 'Ad added',
      );
      onSaved?.(saved);
      onOpenChange(false);
    } catch (error) {
      if (error instanceof ApiError && error.details.length) {
        setErrors(
          Object.fromEntries(
            error.details.map((detail) => [
              // Native fields keep their full path (`native.headline`); the rest use the first part.
              detail.path.startsWith('native.')
                ? detail.path
                : (detail.path.split('.')[0] ?? detail.path),
              detail.message,
            ]),
          ),
        );
      }
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const err = (key: string) =>
    errors[key] ? <p className="text-sm text-destructive">{errors[key]}</p> : null;

  return (
    <>
      <DialogHeader>
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 pr-8">
          <DialogTitle>{ad ? `Edit “${ad.name}”` : `New ${format} ad`}</DialogTitle>
          {aiAvailable(aiStatus.data) ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setAiOpen(true)}>
              <Sparkles /> Write with AI
            </Button>
          ) : null}
        </div>
        <DialogDescription>
          Every ad is checked by our team before it runs, usually within one working day.
        </DialogDescription>
      </DialogHeader>
      {approved ? (
        <Alert tone="info">
          Changes to the images, video, texts of a native ad, landing page or category are reviewed
          again. The approved version keeps running until the change is approved. The name,
          description, skip setting and video button text change at once.
        </Alert>
      ) : null}
      {ad?.status === 'rejected' && ad.review ? (
        <Alert tone="error" title="Why it was not approved">
          {ad.review.reason ? AD_REJECTION_REASON_LABELS[ad.review.reason] : ''}
          {ad.review.note ? `: ${ad.review.note}` : ''}. Fix it and save to send it again.
        </Alert>
      ) : null}
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ad-name">Ad name</Label>
            <Input
              id="ad-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
            />
            {err('name')}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="adeditor-ad-category">Ad category</Label>
            <Combobox
              id="adeditor-ad-category"
              options={categoryOptions}
              value={categorySlug}
              onChange={setCategorySlug}
              placeholder="What is the ad about?"
            />
            {chosen?.sensitive ? (
              <p className="text-xs text-warning">
                Restricted category: it only shows on websites that allow it.
              </p>
            ) : null}
            {err('categorySlug')}
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ad-url">Landing page</Label>
          <Input
            id="ad-url"
            type="url"
            value={landingUrl}
            onChange={(e) => setLandingUrl(e.target.value)}
            placeholder="https://www.example.com/offer"
          />
          {err('landingUrl')}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={addUtm} onCheckedChange={(value) => setAddUtm(value === true)} />
            Add UTM tags so your analytics shows visits from Adspherio
          </label>
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5">
              <Label htmlFor="ad-click-id" className="font-normal">
                Add click id to my link
              </Label>
              <p id="ad-click-id-hint" className="text-xs text-muted-foreground">
                Needed to count conversions. Turn it off only if your site breaks on extra link
                parameters.
              </p>
            </div>
            <Switch
              id="ad-click-id"
              aria-describedby="ad-click-id-hint"
              checked={appendClickId}
              onCheckedChange={setAppendClickId}
            />
          </div>
        </div>

        {format === 'native' ? (
          <NativeAdFields value={native} onChange={setNative} errors={errors} limits={limits} />
        ) : format === 'banner' ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="adeditor-sizes">Sizes</Label>
              <MultiSelect
                id="adeditor-sizes"
                aria-describedby={`adeditor-sizes-hint${appOnlySizes(sizes).length && !socialChannel ? ' adeditor-sizes-apps' : ''}`}
                options={
                  socialChannel
                    ? AD_SIZE_OPTIONS.filter((option) =>
                        socialSizeKeys(socialChannel).includes(option.value),
                      ).map((option) => ({
                        ...option,
                        // Interstitial sizes are just image sizes on Instagram and Facebook.
                        label: option.label.replace(' · apps only', ''),
                      }))
                    : AD_SIZE_OPTIONS
                }
                value={sizes}
                onChange={setSizes}
                placeholder="Choose sizes"
              />
              <p id="adeditor-sizes-hint" className="text-xs text-muted-foreground">
                {socialChannel ? (
                  `Upload one image for each size. ${SOCIAL_SIZE_HINTS[socialChannel]}`
                ) : (
                  <>
                    Upload one image for each size. More sizes fit more ad spaces. Sizes marked
                    “apps only” are full-screen interstitials in apps.
                  </>
                )}
              </p>
              {appOnlySizes(sizes).length && !socialChannel ? (
                <p id="adeditor-sizes-apps" className="text-xs text-brand-navy">
                  {appOnlySizes(sizes)
                    .map((size) => size.replace('x', '×'))
                    .join(', ')}{' '}
                  {appOnlySizes(sizes).length === 1 ? 'shows' : 'show'} only in apps, full screen,
                  never on websites.
                  {channels && !channels.includes('app')
                    ? ' This campaign shows on websites only, so choose Apps or Both under “Where ads show” for these to run.'
                    : ''}
                </p>
              ) : null}
              {err('banners')}
            </div>
            <div className="grid gap-3">
              {sizes.map((size) => (
                <BannerSlot
                  key={size}
                  sizeKey={size}
                  current={banners[size]}
                  limits={limits}
                  onChange={(choice) => setBanners((all) => ({ ...all, [size]: choice }))}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Video</Label>
              {video && source?.video?.key === video.key ? (
                <div className="space-y-2">
                  <VideoPreview video={source.video} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setVideo(undefined)}
                  >
                    Replace video
                  </Button>
                </div>
              ) : (
                <FileUpload
                  purpose="creative_video"
                  validate={async (file) => {
                    if (limits && file.size > limits.videoMaxBytes)
                      return `The video is ${Math.round(file.size / 1024 / 1024).toString()} MB. The limit is ${Math.round(limits.videoMaxBytes / 1024 / 1024).toString()} MB.`;
                    const seconds = await readVideoSeconds(file);
                    if (
                      seconds !== null &&
                      limits &&
                      seconds > limits.videoMaxDurationSeconds + 0.5
                    )
                      return `The video is ${seconds.toFixed(0)} s. The limit is ${limits.videoMaxDurationSeconds.toString()} s.`;
                    if (seconds !== null && seconds < 5)
                      return 'The video must be at least 5 seconds.';
                    return null;
                  }}
                  hint={`MP4 (H.264) or WebM, 5–${String(limits?.videoMaxDurationSeconds ?? 60)} seconds, 16:9, 9:16 or 1:1. We check it and make a poster after upload.`}
                  onUploaded={(file) =>
                    setVideo({ key: file.key, url: file.url ?? '', bytes: file.size })
                  }
                  onCleared={() => setVideo(undefined)}
                />
              )}
              {err('videoKey')}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex items-center justify-between gap-3 rounded-control border p-3 text-sm">
                <span>
                  Skippable
                  <span className="block text-xs text-muted-foreground">
                    The skip button shows after {String(limits?.skipAfterSeconds ?? 5)} seconds
                  </span>
                </span>
                <Switch checked={skippable} onCheckedChange={setSkippable} />
              </label>
              <div className="space-y-1.5">
                <OptionalLabel htmlFor="ad-cta" optional>
                  Button text
                </OptionalLabel>
                <Input
                  id="ad-cta"
                  value={ctaText}
                  onChange={(e) => setCtaText(e.target.value)}
                  placeholder="Shop now"
                  maxLength={30}
                />
              </div>
            </div>
            <div className="space-y-2">
              <OptionalLabel optional>Backup image if the video cannot play</OptionalLabel>
              <Combobox
                options={WEB_AD_SIZE_OPTIONS}
                value={companionSize}
                onChange={(value) => {
                  setCompanionSize(value);
                  setCompanion(undefined);
                }}
                placeholder="No backup image"
              />
              {companionSize ? (
                <BannerSlot
                  sizeKey={companionSize}
                  current={companion}
                  limits={limits}
                  onChange={setCompanion}
                />
              ) : null}
              {err('companion')}
            </div>
          </div>
        )}

        {format === 'native' ? null : (
          <div className="space-y-1.5">
            <OptionalLabel htmlFor="ad-alt" optional={format === 'video'}>
              {format === 'banner' ? 'Image description' : 'Description'}
            </OptionalLabel>
            <Input
              id="ad-alt"
              value={altText}
              onChange={(e) => setAltText(e.target.value)}
              maxLength={150}
              placeholder="Read out by screen readers, for example “Diwali sale: 40% off”"
            />
            {err('altText')}
          </div>
        )}

        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={policy}
            onCheckedChange={(value) => setPolicy(value === true)}
            className="mt-0.5"
          />
          <span>
            This ad follows the{' '}
            <Link to="/legal/ad-policy" target="_blank" className="text-primary underline">
              ad content policy
            </Link>
            , and I have the right to use everything in it.
          </span>
        </label>
        {err('policyAccepted')}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : ad ? 'Save ad' : 'Add ad'}
        </Button>
      </DialogFooter>
      <AiAdTextDialog
        open={aiOpen}
        onOpenChange={setAiOpen}
        campaignId={campaignId}
        format={format}
        landingUrl={landingUrl}
        categorySlug={categorySlug}
        status={aiStatus.data}
        onUse={applySuggestion}
      />
    </>
  );
}
