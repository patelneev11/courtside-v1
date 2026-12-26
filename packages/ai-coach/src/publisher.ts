import type { JobQueue, JobStore } from './ports.js';

/** Safe to replay: a crash between send and markPublished only produces a duplicate delivery. */
export async function publishOutbox(store: JobStore, queue: JobQueue): Promise<void> {
  for (const jobId of await store.pendingOutbox()) {
    await queue.send(JSON.stringify({ jobId }));
    await store.markPublished(jobId);
  }
}
