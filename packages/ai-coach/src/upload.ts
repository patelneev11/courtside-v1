import { z } from 'zod';
import type { UploadRecord } from './records.js';

export const clipUploadRequestSchema = z.strictObject({
  contentType: z.enum(['video/mp4', 'video/quicktime', 'video/webm']),
  sizeBytes: z.number().int().positive(),
});

export type ClipUploadRequest = z.infer<typeof clipUploadRequestSchema>;

export const SANDBOX_UPLOAD_ORIGIN = 'https://sandbox-uploads.invalid';
export const MAX_UPLOAD_GRANT_TTL_MS = 5 * 60_000;

export interface ClipUploadGrant {
  uploadId: string;
  method: 'PUT';
  url: string;
  headers: { 'Content-Type': ClipUploadRequest['contentType']; 'Content-Length': string };
  expiresAt: number;
}

export interface ClipUpload {
  id: string;
  uploadUrl: string;
  contentType: ClipUploadRequest['contentType'];
  expiresAt: string;
}

const grantSchema = z.strictObject({
  uploadId: z.uuid(),
  method: z.literal('PUT'),
  url: z.string().max(8_192),
  headers: z.strictObject({
    'Content-Type': clipUploadRequestSchema.shape.contentType,
    'Content-Length': z.string(),
  }),
  expiresAt: z.number().int(),
});

export function validateClipUploadGrant(
  value: unknown, request: ClipUploadRequest, issuedAt: number, now: number,
): ClipUploadGrant | null {
  const parsed = grantSchema.safeParse(value);
  if (!parsed.success) return null;
  const grant = parsed.data;
  const url = URL.parse(grant.url);
  if (!url || url.protocol !== 'https:' || url.origin !== SANDBOX_UPLOAD_ORIGIN ||
      url.username || url.password || url.hash ||
      grant.expiresAt <= now || grant.expiresAt > issuedAt + MAX_UPLOAD_GRANT_TTL_MS ||
      grant.headers['Content-Type'] !== request.contentType ||
      grant.headers['Content-Length'] !== String(request.sizeBytes)) return null;
  return grant;
}

/** The signer must bind PUT, object, MIME, byte length and expiry to the same capability. */
export interface ClipUploads {
  presign(ownerUserId: string, request: ClipUploadRequest, now: number): Promise<ClipUploadGrant>;
  upload(uploadId: string): Promise<UploadRecord | { uploadId: string; ownerUserId: string; pending: true } | undefined>;
}
