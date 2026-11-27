import { type JobsOptions, Queue } from "bullmq";
import type { Redis } from "ioredis";
import { type JobPayloads, QUEUES, type QueueName } from "./jobs";

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 2_000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

/** BullMQ forbids ":" in custom job ids, so build ids with a safe separator. */
export const jobId = (...parts: string[]) => parts.join("__");

/** A typed producer for every queue. Create once per process and share. */
export class JobQueues {
  private readonly queues = new Map<QueueName, Queue>();

  constructor(private readonly connection: Redis) {}

  private get(name: QueueName): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, {
        connection: this.connection,
        defaultJobOptions: DEFAULT_JOB_OPTIONS,
      });
      this.queues.set(name, queue);
    }
    return queue;
  }

  async add<N extends QueueName>(name: N, payload: JobPayloads[N], opts: JobsOptions = {}) {
    return this.get(name).add(name, payload, opts);
  }

  /**
   * Debounced job: if a delayed job with this id is still waiting, push its delay back;
   * otherwise schedule a new one. Used to judge a trace only after it stops receiving spans.
   */
  async debounce<N extends QueueName>(
    name: N,
    id: string,
    payload: JobPayloads[N],
    delayMs: number,
  ): Promise<void> {
    const queue = this.get(name);
    const existing = await queue.getJob(id);
    if (existing && (await existing.isDelayed())) {
      await existing.changeDelay(delayMs);
      return;
    }
    if (existing) {
      // Finished or failed earlier: replace it so new spans trigger a fresh run.
      const state = await existing.getState();
      if (state === "completed" || state === "failed") await existing.remove();
      else return; // Already running; the next batch will re-schedule.
    }
    await queue.add(name, payload, { jobId: id, delay: delayMs });
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

export { QUEUES };
