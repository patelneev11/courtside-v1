import { randomUUID } from 'node:crypto';
import { uploadRecordSchema, type UploadRecord } from '../records.js';
import { MAX_UPLOAD_GRANT_TTL_MS, SANDBOX_UPLOAD_ORIGIN, type ClipUploadGrant, type ClipUploadRequest, type ClipUploads } from '../upload.js';

/** Simulates signing and storage locally. Its URLs are deliberately not fetchable. */
export class InMemoryClipUploads implements ClipUploads {
  private readonly pending = new Map<string, { grant: ClipUploadGrant; ownerUserId: string; sizeBytes: number }>();
  private readonly completed = new Map<string, UploadRecord>();

  constructor(private readonly ttlMs: number) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_UPLOAD_GRANT_TTL_MS) {
      throw new RangeError('Invalid upload grant TTL');
    }
  }

  async presign(ownerUserId: string, request: ClipUploadRequest, now: number): Promise<ClipUploadGrant> {
    const uploadId = randomUUID();
    const grant: ClipUploadGrant = {
      uploadId,
      method: 'PUT',
      url: `${SANDBOX_UPLOAD_ORIGIN}/clips/${uploadId}?grant=${randomUUID()}`,
      headers: { 'Content-Type': request.contentType, 'Content-Length': String(request.sizeBytes) },
      expiresAt: now + this.ttlMs,
    };
    this.pending.set(uploadId, { grant, ownerUserId, sizeBytes: request.sizeBytes });
    setTimeout(() => this.pending.delete(uploadId), this.ttlMs).unref();
    return structuredClone(grant);
  }

  /** Test-only storage callback; measurements stand in for metadata read from the stored object. */
  complete(
    grantUrl: string,
    measured: { method: string; sizeBytes: number; durationMs: number; contentType: string },
    now: number,
  ): boolean {
    const pending = [...this.pending.values()].find(({ grant }) => grant.url === grantUrl);
    if (!pending || now >= pending.grant.expiresAt || measured.method !== pending.grant.method ||
        measured.sizeBytes !== pending.sizeBytes || measured.contentType !== pending.grant.headers['Content-Type']) {
      return false;
    }
    const { uploadId } = pending.grant;
    const record = uploadRecordSchema.safeParse({
      uploadId, ownerUserId: pending.ownerUserId,
      sizeBytes: measured.sizeBytes, durationMs: measured.durationMs, uploadCompletedAt: now,
    });
    if (!record.success) return false;
    this.pending.delete(uploadId);
    this.completed.set(uploadId, record.data);
    return true;
  }

  async upload(uploadId: string) {
    const completed = this.completed.get(uploadId);
    if (completed) return structuredClone(completed);
    const pending = this.pending.get(uploadId);
    if (pending) return { uploadId, ownerUserId: pending.ownerUserId, pending: true as const };
  }
}
