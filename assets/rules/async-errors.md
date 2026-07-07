# Async Operations and Error Handling

Silent failures are unacceptable. Every async operation must be resilient and observable.

## Mandatory Pattern

```typescript
async function performOperation() {
  try {
    const result = await riskyOperation();
    return { success: true, data: result };
  } catch (error) {
    // 1. LOG with full context
    logger.error("performOperation failed", { error, context });

    // 2. CLASSIFY - transient vs permanent
    if (isTransient(error)) {
      // 3. RETRY with exponential backoff
      return await retryWithBackoff(riskyOperation, { maxRetries: 3 });
    }

    // 4. FALLBACK to degraded behavior if possible
    const fallback = getCachedOrDefault();
    if (fallback) {
      logger.warn("performOperation using fallback", { fallback });
      return { success: true, data: fallback, degraded: true };
    }

    // 5. PROPAGATE with meaningful error - never swallow
    throw new ApplicationError("Operation failed after exhausting retries", { cause: error });
  }
}
```

## Hard Rules

- Never use `catch (e) {}` - empty catch blocks are bugs disguised as code
- Never fire-and-forget async calls without `.catch()` or `await` inside `try/catch`
- Timeouts are mandatory on all external calls - no operation hangs indefinitely
- `Promise.all` for true parallelism; `for...of` with `await` for sequential with error propagation
- Never `await` inside `forEach` - use `Promise.all` or `for...of`
- Cap fan-out parallelism: `p-limit` (Node) / `asyncio.Semaphore` (Python)
- Never hold a DB transaction open while making external HTTP calls

## Structured Logging

All errors must include: timestamp, operation name, correlation/request ID, error type, message, stack trace. Use JSON-structured logging.

```typescript
import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: ["req.headers.authorization", "body.password", "body.ssn"],
  base: {
    env:     process.env.NODE_ENV,
    service: process.env.SERVICE_NAME,
    version: process.env.APP_VERSION,
  },
});

// Always include correlation IDs
logger.info({ traceId, userId, action: "user.created", durationMs: 42 }, "User created");
```

## Typed Error Results

Prefer returning `Result<T, E>` or `{success, data, error}` objects over throwing for expected failure modes. Reserve exceptions for truly unexpected failures.

```typescript
type Result<T, E = AppError> =
  | { success: true;  data: T }
  | { success: false; error: E };
```

## Retry Strategy

Exponential backoff with jitter prevents thundering herd:

```python
@shared_task(
    bind=True,
    autoretry_for=(OperationalError, IOError),
    retry_backoff=True,       # 1s, 2s, 4s, 8s...
    retry_backoff_max=60,
    retry_jitter=True,
    max_retries=5,
    acks_late=True,           # only ack after successful processing
    reject_on_worker_lost=True,
)
def send_email_task(self, *, to, template_id, variables):
    ...
```

## Health Checks

Every service exposes:
- `GET /health/live` - returns 200 if the process is alive
- `GET /health/ready` - checks DB, Redis, external dependencies; returns 503 if degraded

## Concurrency Rules

- DB connection pools: size = (CPU cores x 2) + effective_spindle_count
- Circuit breakers for any dependency that can go down
- Background jobs and queue consumers need heartbeats so monitoring knows they are alive
