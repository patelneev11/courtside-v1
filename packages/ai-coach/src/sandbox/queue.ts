import type { Delivery, JobQueue } from '../ports.js';

interface Message {
  body: string;
  receiveCount: number;
  visibleAt: number;
}

/** In-memory fake of SQS with a redrive policy. */
export class InMemoryQueue implements JobQueue {
  readonly deadLetters: string[] = [];
  private readonly messages = new Map<string, Message>();
  private sequence = 0;

  constructor(
    private readonly options: {
      maxReceiveCount: number;
      visibilityTimeoutSeconds: number;
      onDeadLetter?: (body: string) => void;
    },
  ) {}

  get size() {
    return this.messages.size;
  }

  async send(body: string) {
    this.messages.set(`receipt-${++this.sequence}`, { body, receiveCount: 0, visibleAt: 0 });
  }

  async receive(): Promise<Delivery | null> {
    const now = Date.now();
    for (const [receiptHandle, message] of this.messages) {
      if (message.visibleAt > now) continue;
      if (message.receiveCount >= this.options.maxReceiveCount) {
        this.messages.delete(receiptHandle);
        this.deadLetters.push(message.body);
        this.options.onDeadLetter?.(message.body);
        continue;
      }
      message.receiveCount += 1;
      message.visibleAt = now + this.options.visibilityTimeoutSeconds * 1000;
      return { body: message.body, receiptHandle };
    }
    return null;
  }

  async delete(receiptHandle: string) {
    this.messages.delete(receiptHandle);
  }

  async changeVisibility(receiptHandle: string, seconds: number) {
    const message = this.messages.get(receiptHandle);
    if (message) message.visibleAt = Date.now() + seconds * 1000;
  }
}
