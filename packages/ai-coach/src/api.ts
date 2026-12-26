import { checkConsent, type AdmissionTerms, type RejectionReason } from './admission.js';
import type { JobStore } from './ports.js';
import type { AdmissionRecords } from './records.js';
import type { ClipAnalysisJob, ClipAnalysisResult, FailureReason, JobStatus } from './schema.js';
import { clipUploadRequestSchema, validateClipUploadGrant, type ClipUploads } from './upload.js';

export interface ClipJobView {
  jobId: string;
  status: JobStatus;
  admittedAt: number;
  deadlineAt: number;
  finishedAt?: number;
  result?: ClipAnalysisResult;
  failureReason?: FailureReason;
}

function publicJob(job: ClipAnalysisJob): ClipJobView {
  return {
    jobId: job.id, status: job.status, admittedAt: job.admittedAt, deadlineAt: job.deadlineAt,
    ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
    ...(job.result === undefined ? {} : { result: job.result }),
    ...(job.failureReason === undefined ? {} : { failureReason: job.failureReason }),
  };
}

function reject(reason: RejectionReason) {
  const status =
    reason === 'upload_not_found' ? 404 :
    reason === 'clip_too_large' ? 413 :
    reason === 'upload_incomplete' ? 409 :
    reason === 'age_unverified' || reason === 'parental_consent_required' || reason === 'consent_required' ? 403 :
    reason === 'quota_exhausted' || reason === 'user_spend_cap' ? 429 :
    reason === 'global_daily_cap' || reason === 'global_monthly_cap' ? 503 : 400;
  return { status, body: { reason } };
}

/** Framework-neutral handlers. Session and terms are supplied by the trusted application, not the body. */
export function createClipApi(deps: {
  store: JobStore;
  subjects: Pick<AdmissionRecords, 'subject'>;
  uploads: ClipUploads;
  termsFor(userId: string): AdmissionTerms | Promise<AdmissionTerms>;
}) {
  type Session = { userId: string } | null;
  const unauthorized = () => ({ status: 401, body: { reason: 'unauthenticated' } });

  return {
    async presign(session: Session, input: unknown) {
      if (!session) return unauthorized();
      const parsed = clipUploadRequestSchema.safeParse(input);
      if (!parsed.success) return reject('invalid_request');
      const consent = checkConsent(await deps.subjects.subject(session.userId));
      if (!consent.ok) return reject(consent.reason);
      const { limits } = await deps.termsFor(session.userId);
      if (parsed.data.sizeBytes > limits.maxClipBytes) return reject('clip_too_large');
      const issuedAt = Date.now();
      const grant = await deps.uploads.presign(session.userId, { ...parsed.data }, issuedAt);
      const validated = validateClipUploadGrant(grant, parsed.data, issuedAt, Date.now());
      return validated
        ? { status: 201, body: validated }
        : { status: 502, body: { reason: 'invalid_upload_grant' } };
    },

    async admit(session: Session, input: unknown) {
      if (!session) return unauthorized();
      const terms = await deps.termsFor(session.userId);
      const outcome = await deps.store.admit(session.userId, input, terms, Date.now());
      if (!outcome.ok) return reject(outcome.reason);
      return { status: outcome.duplicate ? 200 : 202, body: publicJob(outcome.job) };
    },

    async poll(session: Session, jobId: string) {
      if (!session) return unauthorized();
      const job = await deps.store.getForUser(jobId, session.userId);
      return job ? { status: 200, body: publicJob(job) } : { status: 404, body: { reason: 'job_not_found' } };
    },
  };
}
