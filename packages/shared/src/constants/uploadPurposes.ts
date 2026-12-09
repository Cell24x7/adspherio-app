import { BANNER_FILE_TYPES, BANNER_RULES, VIDEO_FILE_TYPES, VIDEO_RULES } from './creativeRules';

/** Upload purposes: which files are allowed, how big, and which bucket they go to. */
export interface UploadPurposeRule {
  readonly allowedMimeTypes: readonly string[];
  readonly maxBytes: number;
  readonly bucket: 'public' | 'private';
  readonly prefix: string;
}

export const UploadPurpose = {
  CreativeImage: 'creative_image',
  CreativeVideo: 'creative_video',
  KycDocument: 'kyc_document',
  DevTest: 'dev_test',
} as const;
export type UploadPurpose = (typeof UploadPurpose)[keyof typeof UploadPurpose];

export const UPLOAD_PURPOSES = {
  creative_image: {
    allowedMimeTypes: BANNER_FILE_TYPES.map((t) => t.mime),
    maxBytes: BANNER_RULES.hardMaxBytes,
    bucket: 'public',
    prefix: 'creatives/images',
  },
  creative_video: {
    allowedMimeTypes: VIDEO_FILE_TYPES.map((t) => t.mime),
    maxBytes: VIDEO_RULES.hardMaxBytes,
    bucket: 'public',
    prefix: 'creatives/videos',
  },
  kyc_document: {
    allowedMimeTypes: ['application/pdf', 'image/jpeg', 'image/png'],
    maxBytes: 5 * 1024 * 1024,
    bucket: 'private',
    prefix: 'kyc',
  },
  dev_test: {
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    maxBytes: 2 * 1024 * 1024,
    bucket: 'public',
    prefix: 'dev-test',
  },
} as const satisfies Record<UploadPurpose, UploadPurposeRule>;

/** File extension to use for each allowed MIME type (never taken from the user's file name). */
export const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
};
