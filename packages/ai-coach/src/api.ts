import { admissionTermsSchema, checkConsent, type AdmissionTerms, type RejectionReason } from './admission.js';
import type { JobStore } from './ports.js';
import type { AdmissionRecords } from './records.js';
import { createClipJobInputSchema, idempotencyKeySchema, type ClipAnalysisJob, type JobStatus } from './schema.js';
import { clipUploadRequestSchema, validateClipUploadGrant, type ClipUpload, type ClipUploadRequest, type ClipUploads } from './upload.js';

export const MAX_UPLOAD_GRANT_CACHE_ENTRIES = 1_024;

export interface ClipJobView {
  id: string;
  uploadId: string;
  status: JobStatus;
  admittedAt: string;
  deadlineAt: string;
  finishedAt: string | null;
  failureCode: 'DEADLINE_EXCEEDED' | 'ANALYSIS_FAILED' | 'CONSENT_REVOKED' | null;
}

function publicJob(job: ClipAnalysisJob): ClipJobView {
  return {
    id: job.id, uploadId: job.clip.uploadId, status: job.status,
    admittedAt: new Date(job.admittedAt).toISOString(),
    deadlineAt: new Date(job.deadlineAt).toISOString(),
    finishedAt: job.finishedAt === undefined ? null : new Date(job.finishedAt).toISOString(),
    failureCode: job.failureReason === 'consent_withdrawn' ? 'CONSENT_REVOKED'
      : job.status === 'expired' ? 'DEADLINE_EXCEEDED' : job.status === 'failed' ? 'ANALYSIS_FAILED' : null,
  };
}

const fail = <Code extends string>(code: Code) => ({ ok: false as const, code });
const success = <Value>(value: Value) => ({ ok: true as const, value });

function reject(reason: RejectionReason) {
  switch (reason) {
    case 'invalid_request': return fail('VALIDATION_ERROR');
    case 'age_unverified': return fail('AGE_INELIGIBLE');
    case 'parental_consent_required': return fail('MINOR_AI_COACH_RESTRICTED');
    case 'consent_required': return fail('FORBIDDEN');
    case 'upload_not_found': return fail('CLIP_UPLOAD_NOT_FOUND');
    case 'upload_incomplete': return fail('CLIP_UPLOAD_INCOMPLETE');
    case 'idempotency_conflict': return fail('IDEMPOTENCY_CONFLICT');
    case 'invalid_upload':
    case 'clip_too_large':
    case 'clip_too_long':
    case 'input_too_long': return fail('CLIP_INVALID');
    case 'quota_exhausted':
    case 'user_spend_cap': return fail('RATE_LIMITED');
    case 'invalid_terms':
    case 'ledger_overflow':
    case 'global_daily_cap':
    case 'global_monthly_cap': return fail('AI_COACH_CAPACITY_UNAVAILABLE');
  }
}

/** Domain adapter; authentication, entitlement, CSRF and HTTP framing belong to the calling service. */
export function createClipApi(deps: {
  store: JobStore;
  subjects: Pick<AdmissionRecords, 'subject'>;
  uploads: ClipUploads;
  termsFor(userId: string): AdmissionTerms | Promise<AdmissionTerms>;
}) {
  type Session = { userId: string } | null;
  const grants = new Map<string, {
    request: ClipUploadRequest;
    issued: Promise<ReturnType<typeof success<ClipUpload>> | ReturnType<typeof fail<'CLIP_UPLOAD_UNAVAILABLE'>>>;
  }>();
  const expiredKeys = new Set<string>();

  function expireGrant(key: string) {
    grants.delete(key);
    if (expiredKeys.size === MAX_UPLOAD_GRANT_CACHE_ENTRIES) {
      expiredKeys.delete(expiredKeys.values().next().value!);
    }
    expiredKeys.add(key);
  }

  return {
    async presign(session: Session, input: unknown, idempotencyKey: unknown) {
      if (!session) return fail('UNAUTHENTICATED');
      const parsed = clipUploadRequestSchema.safeParse(input);
      if (!parsed.success || !idempotencyKeySchema.safeParse(idempotencyKey).success) return fail('VALIDATION_ERROR');
      const consent = checkConsent(await deps.subjects.subject(session.userId));
      if (!consent.ok) return reject(consent.reason);
      const key = JSON.stringify([session.userId, idempotencyKey]);
      const terms = admissionTermsSchema.safeParse(await deps.termsFor(session.userId));
      if (!terms.success) return fail('CLIP_UPLOAD_UNAVAILABLE');
      const { limits } = terms.data;
      if (expiredKeys.has(key)) return fail('IDEMPOTENCY_CONFLICT');
      const existing = grants.get(key);
      if (existing) {
        if (existing.request.contentType !== parsed.data.contentType || existing.request.sizeBytes !== parsed.data.sizeBytes) {
          return fail('IDEMPOTENCY_CONFLICT');
        }
        const replay = await existing.issued;
        if (replay.ok && Date.parse(replay.value.expiresAt) <= Date.now()) return fail('IDEMPOTENCY_CONFLICT');
        return replay.ok ? success({ ...replay.value }) : replay;
      }
      if (parsed.data.sizeBytes > limits.maxClipBytes) return fail('CLIP_INVALID');
      if (grants.size >= MAX_UPLOAD_GRANT_CACHE_ENTRIES) return fail('CLIP_UPLOAD_UNAVAILABLE');
      const issued = Promise.resolve().then(async () => {
        const issuedAt = Date.now();
        const grant = await deps.uploads.presign(session.userId, { ...parsed.data }, issuedAt);
        const validated = validateClipUploadGrant(grant, parsed.data, issuedAt, Date.now());
        return validated ? success({
          id: validated.uploadId, uploadUrl: validated.url, contentType: validated.headers['Content-Type'],
          expiresAt: new Date(validated.expiresAt).toISOString(),
        }) : fail('CLIP_UPLOAD_UNAVAILABLE');
      }).catch(() => fail('CLIP_UPLOAD_UNAVAILABLE'));
      grants.set(key, { request: parsed.data, issued });
      const outcome = await issued;
      if (!outcome.ok) {
        grants.delete(key);
        return outcome;
      }
      const remainingMs = Date.parse(outcome.value.expiresAt) - Date.now();
      if (remainingMs <= 0) {
        expireGrant(key);
        return fail('IDEMPOTENCY_CONFLICT');
      }
      setTimeout(expireGrant, remainingMs, key).unref();
      return success({ ...outcome.value });
    },

    async admit(session: Session, input: unknown, idempotencyKey: unknown) {
      if (!session) return fail('UNAUTHENTICATED');
      const parsed = createClipJobInputSchema.safeParse(input);
      const key = idempotencyKeySchema.safeParse(idempotencyKey);
      if (!parsed.success || !key.success) return fail('VALIDATION_ERROR');
      const terms = admissionTermsSchema.safeParse(await deps.termsFor(session.userId));
      if (!terms.success) return reject('invalid_terms');
      const outcome = await deps.store.admit(
        session.userId, { ...parsed.data, idempotencyKey: key.data, statedInjuries: [] }, terms.data, Date.now(),
      );
      if (!outcome.ok) return reject(outcome.reason);
      const jobId = outcome.job.id;
      return { ...success({ jobId }), location: `/ai-coach/jobs/${encodeURIComponent(jobId)}` };
    },

    async poll(session: Session, jobId: string) {
      if (!session) return fail('UNAUTHENTICATED');
      const job = await deps.store.getForUser(jobId, session.userId);
      return job ? success(publicJob(job)) : fail('AI_COACH_JOB_NOT_FOUND');
    },

    async feedback(session: Session, jobId: string) {
      if (!session) return fail('UNAUTHENTICATED');
      const job = await deps.store.getForUser(jobId, session.userId);
      if (!job) return fail('AI_COACH_JOB_NOT_FOUND');
      const consent = checkConsent(await deps.subjects.subject(session.userId));
      if (!consent.ok || consent.consentVersion !== job.consentVersion) return fail('CONSENT_REQUIRED');
      if (job.status !== 'succeeded' || !job.result) return fail('AI_COACH_FEEDBACK_UNAVAILABLE');
      return success({ jobId, clip: job.clip, result: job.result });
    },
  };
}
