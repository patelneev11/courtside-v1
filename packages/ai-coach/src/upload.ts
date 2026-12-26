import { z } from 'zod';
import type { UploadRecord } from './records.js';

export const clipUploadRequestSchema = z.strictObject({
  contentType: z.enum(['video/mp4', 'video/quicktime', 'video/webm']),
  sizeBytes: z.number().int().positive(),
});

export type ClipUploadRequest = z.infer<typeof clipUploadRequestSchema>;

export interface ClipUploadGrant {
  uploadId: string;
  method: 'PUT';
  url: string;
  headers: { 'Content-Type': ClipUploadRequest['contentType']; 'Content-Length': string };
  expiresAt: number;
}

/** Issues a scoped grant for one object; only verified, completed uploads are visible to admission. */
export interface ClipUploads {
  presign(ownerUserId: string, request: ClipUploadRequest, now: number): Promise<ClipUploadGrant>;
  upload(uploadId: string): Promise<UploadRecord | undefined>;
}
