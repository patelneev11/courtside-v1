import { z } from 'zod';
import { clipSchema } from './schema.js';

/**
 * Server-owned records that admission reads. They come from our database, never from the request, and are
 * still validated so a missing or malformed value fails closed.
 */
export const subjectRecordSchema = z.strictObject({
  ageYears: z.number().int().min(0).max(130),
  consent: z.strictObject({ version: z.string().min(1).max(200), healthData: z.boolean(), video: z.boolean() }),
  /** Verifiable parental consent, required under 13 (COPPA). */
  verifiedParentalConsent: z.boolean(),
});

/** Written by upload processing, which measures the stored file. */
export const uploadRecordSchema = clipSchema.extend({ ownerUserId: z.string().min(1).max(200) });

export type SubjectRecord = z.infer<typeof subjectRecordSchema>;
export type UploadRecord = z.infer<typeof uploadRecordSchema>;

export interface AdmissionRecords {
  subject(userId: string): Promise<unknown>;
  upload(uploadId: string): Promise<unknown>;
}
