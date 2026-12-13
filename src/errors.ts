import type { Ai33Task } from './types.js';

/** An HTTP request to ai33.pro failed, or ai33.pro answered `success: false`. */
export class Ai33Error extends Error {
  /** HTTP status code (0 when the request never got an answer). */
  readonly status: number;
  /** ai33.pro's own error code from the response body, such as `server_busy`. */
  readonly code?: string;
  /** How long ai33.pro asked to wait before trying again, from its Retry-After header. */
  readonly retryAfterMs?: number;
  /** The parsed response body, for debugging. */
  readonly body?: unknown;

  constructor(
    message: string,
    options: { status: number; code?: string; retryAfterMs?: number; body?: unknown; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = 'Ai33Error';
    this.status = options.status;
    this.code = options.code;
    this.retryAfterMs = options.retryAfterMs;
    this.body = options.body;
  }

  /** ai33.pro is asking to slow down (429 or 503 server_busy), not reporting a real failure. */
  get isBusy(): boolean {
    return this.status === 429 || (this.status === 503 && (this.code === 'server_busy' || !this.code));
  }

  /**
   * The request may work if asked again: busy, a 5xx, a timeout or no
   * connection. Used while polling, where asking again is always safe.
   */
  get isTransient(): boolean {
    return this.isBusy || this.status >= 500 || this.code === 'timeout' || this.code === 'network_error';
  }
}

/** A task was accepted but finished with status `error`. */
export class Ai33TaskError extends Error {
  readonly task: Ai33Task;

  constructor(task: Ai33Task) {
    super(task.error_message || `ai33.pro task ${task.id} failed`);
    this.name = 'Ai33TaskError';
    this.task = task;
  }
}

/** A task did not finish within the time allowed by `waitTimeoutMs`. */
export class Ai33TimeoutError extends Error {
  readonly taskId: string;

  constructor(taskId: string, timeoutMs: number) {
    super(`ai33.pro task ${taskId} did not finish within ${timeoutMs} ms`);
    this.name = 'Ai33TimeoutError';
    this.taskId = taskId;
  }
}
