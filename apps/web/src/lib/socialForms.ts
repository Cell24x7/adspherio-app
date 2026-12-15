/**
 * The channel fields of a social campaign as form drafts (M15, plan 17 S6): from the campaign,
 * checked with the shared schemas, and turned into the request body. Field errors are keyed by
 * path (`name`, `meta.placements`, `google.keywords`, …), the same as the API's details.
 */
import {
  googleSettingsSchema,
  metaSettingsSchema,
  type AudienceGender,
  type CampaignDetail,
  type GoogleCampaignType,
  type KeywordMatchType,
  type MetaCallToAction,
  type MetaObjective,
  type MetaPlacement,
  type SocialChannel,
  type UpdateSocialSettingsRequest,
} from '@adspherio/shared';

import { ApiError } from '@/lib/api/client';

export type SocialErrors = Record<string, string>;

/** Non-empty trimmed lines of a text area. */
export const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

// ---------------------------------------------------------------------------------------------

export interface MetaDraft {
  objective: MetaObjective;
  placements: MetaPlacement[];
  ageMin: string;
  ageMax: string;
  genders: AudienceGender[];
  primaryText: string;
  headline: string;
  callToAction: MetaCallToAction;
}

export interface GoogleDraft {
  campaignType: GoogleCampaignType;
  keywordsText: string;
  matchType: KeywordMatchType;
  headlinesText: string;
  descriptionsText: string;
  finalUrl: string;
  genders: AudienceGender[];
}

export function metaDraftFrom(
  meta: NonNullable<CampaignDetail['social']>['meta'] | undefined,
): MetaDraft {
  return {
    objective: meta?.objective ?? 'traffic',
    placements: meta?.placements ?? ['instagram_feed', 'facebook_feed'],
    ageMin: String(meta?.ageMin ?? 18),
    ageMax: String(meta?.ageMax ?? 65),
    genders: meta?.genders ?? [],
    primaryText: meta?.primaryText ?? '',
    headline: meta?.headline ?? '',
    callToAction: meta?.callToAction ?? 'learn_more',
  };
}

export function googleDraftFrom(
  google: NonNullable<CampaignDetail['social']>['google'] | undefined,
): GoogleDraft {
  return {
    campaignType: google?.campaignType ?? 'search',
    keywordsText: (google?.keywords ?? []).map((keyword) => keyword.text).join('\n'),
    matchType: google?.keywords[0]?.matchType ?? 'broad',
    headlinesText: (google?.headlines ?? []).join('\n'),
    descriptionsText: (google?.descriptions ?? []).join('\n'),
    finalUrl: google?.finalUrl ?? '',
    genders: google?.genders ?? [],
  };
}

const age = (text: string) => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : NaN);

/** Checks a Meta draft with the shared schema; returns the request part or field errors. */
export function metaInput(draft: MetaDraft) {
  const errors: SocialErrors = {};
  const value = {
    objective: draft.objective,
    placements: draft.placements,
    ageMin: age(draft.ageMin),
    ageMax: age(draft.ageMax),
    genders: draft.genders,
    primaryText: draft.primaryText.trim(),
    headline: draft.headline.trim(),
    callToAction: draft.callToAction,
  };
  if (!value.primaryText) errors['meta.primaryText'] = 'Enter the text of the ad';
  else if (value.primaryText.length > 500)
    errors['meta.primaryText'] = 'The text can have up to 500 characters';
  if (!value.headline) errors['meta.headline'] = 'Enter a headline';
  else if (value.headline.length > 100)
    errors['meta.headline'] = 'The headline can have up to 100 characters';
  if (!(value.ageMin >= 18 && value.ageMin <= 65))
    errors['meta.ageMin'] = 'Enter an age from 18 to 65';
  if (!(value.ageMax >= 18 && value.ageMax <= 65))
    errors['meta.ageMax'] = 'Enter an age from 18 to 65';
  const parsed = metaSettingsSchema.safeParse(value);
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const key = `meta.${String(issue.path[0] ?? '')}`;
      errors[key] ??= issue.message;
    }
  return { value, errors };
}

/** Checks a Google draft with the shared schema; returns the request part or field errors. */
export function googleInput(draft: GoogleDraft) {
  const errors: SocialErrors = {};
  const search = draft.campaignType === 'search';
  const headlines = search ? lines(draft.headlinesText) : [];
  const descriptions = search ? lines(draft.descriptionsText) : [];
  const value = {
    campaignType: draft.campaignType,
    keywords: search
      ? lines(draft.keywordsText).map((text) => ({ text, matchType: draft.matchType }))
      : [],
    headlines,
    descriptions,
    ...(search && draft.finalUrl.trim() ? { finalUrl: draft.finalUrl.trim() } : {}),
    genders: search ? [] : draft.genders,
  };
  const long = (list: string[], max: number) => list.findIndex((line) => line.length > max);
  if (search) {
    const headline = long(headlines, 30);
    if (headline >= 0)
      errors['google.headlines'] =
        `Each headline can have up to 30 characters. Line ${String(headline + 1)} has ${String(headlines[headline]!.length)}.`;
    else if (headlines.length > 15) errors['google.headlines'] = 'Add up to 15 headlines';
    const description = long(descriptions, 90);
    if (description >= 0)
      errors['google.descriptions'] =
        `Each description can have up to 90 characters. Line ${String(description + 1)} has ${String(descriptions[description]!.length)}.`;
    else if (descriptions.length > 4) errors['google.descriptions'] = 'Add up to 4 descriptions';
    if (value.keywords.length > 200) errors['google.keywords'] = 'Add up to 200 keywords';
    if (value.finalUrl && !/^https:\/\//i.test(value.finalUrl))
      errors['google.finalUrl'] = 'Enter a link that starts with https://';
  }
  const parsed = googleSettingsSchema.safeParse(value);
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const key = `google.${String(issue.path[0] ?? '')}`;
      errors[key] ??= issue.message;
    }
  return { value, errors };
}

/** The settings body of a channel draft, or field errors. */
export function settingsBody(
  channel: SocialChannel,
  meta: MetaDraft,
  google: GoogleDraft,
): { body: UpdateSocialSettingsRequest | null; errors: SocialErrors } {
  if (channel === 'meta') {
    const { value, errors } = metaInput(meta);
    return { body: Object.keys(errors).length ? null : { meta: value }, errors };
  }
  const { value, errors } = googleInput(google);
  return { body: Object.keys(errors).length ? null : { google: value }, errors };
}

/** API field errors (`details[].path`) as our keys: the first two parts of the path. */
export function apiFieldErrors(error: unknown): SocialErrors {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(
    error.details.map((detail) => [detail.path.split('.').slice(0, 2).join('.'), detail.message]),
  );
}
