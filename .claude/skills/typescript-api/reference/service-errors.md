# TypeScript REST API — Error Handling Reference

## Model

Every error response — 4xx and 500 — uses one envelope:

```json
{ "success": false, "message": "...", "reason_code": 1001 }
```

The one sanctioned extension is `validation_errors: ValidationIssue[]` on validation failures —
`{ path, code, message }`, where `path` is a JSON pointer (`/title`). No other field is ever
added.

**The named anti-pattern:** ad-hoc `reply.status(4xx).send({ type, title, status, ... })` in
route handlers. See Forbidden Patterns.

---

## Directory Layout

```
src/
├── errors/
│   ├── ExtendableError.ts      # abstract base class
│   ├── codes.ts                # reason_code registry
│   ├── types.ts                # ErrorEnvelope + ValidationErrorEnvelope
│   ├── domain.ts               # NotFoundError, DomainValidationError, ConflictError
│   └── helpers.ts              # toValidationIssues(), sendValidationError()
└── middleware/
    └── typedErrorMapper.ts     # Fastify setErrorHandler — class → status
```

---

## Envelope and Base Class

```typescript
// src/errors/types.ts
export interface ErrorEnvelope {
  readonly success: false;
  readonly message: string;
  readonly reason_code: number;
}

// One failed check. Our own shape, not Zod's: fastify-type-provider-zod (v7+) does not hand
// the original ZodIssue to the error handler, so both sources — Fastify's schema validation
// and a manual safeParse — are mapped into this. `path` is a JSON pointer, e.g. '/title'.
export interface ValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

// The one sanctioned extension — only for validation failures
export interface ValidationErrorEnvelope extends ErrorEnvelope {
  readonly validation_errors: readonly ValidationIssue[];
}
```

```typescript
// src/errors/ExtendableError.ts
export abstract class ExtendableError extends Error {
  abstract readonly reason_code: number;

  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    // Restore the prototype chain broken by TypeScript when targeting ES5.
    // Required for instanceof to work correctly across module boundaries.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
```

---

```typescript
// src/errors/codes.ts — the one registry; never inline a numeric literal at a throw site
export const ReasonCode = {
  // 1xxx — domain errors
  NotFound:         1001,
  ValidationFailed: 1002,
  Conflict:         1003,
  // Request rejected by Fastify before any handler ran: malformed JSON, body too large,
  // unsupported content type. Schema-validation failures use ValidationFailed instead.
  RequestRejected:  1004,
  // 5xxx — infrastructure / server errors
  InternalError:    5000,
  UpstreamFailure:  5001,
} as const;
```

---

## Domain Error Classes — `src/errors/domain.ts`

```typescript
import { ExtendableError } from './ExtendableError.js';
import { ReasonCode } from './codes.js';
import type { ValidationIssue } from './types.js';

export class NotFoundError extends ExtendableError {
  readonly reason_code = ReasonCode.NotFound;   // type: 1001

  constructor(resource: string, id: string) {
    super(`${resource} with id '${id}' was not found`);
  }
}

export class DomainValidationError extends ExtendableError {
  readonly reason_code = ReasonCode.ValidationFailed;  // type: 1002
  // `| undefined`, not `?:` — under exactOptionalPropertyTypes an optional property can't be
  // assigned a possibly-undefined value, which is exactly what the constructor does.
  readonly validation_errors: readonly ValidationIssue[] | undefined;

  constructor(message: string, issues?: readonly ValidationIssue[]) {
    super(message);
    this.validation_errors = issues;
  }
}

export class ConflictError extends ExtendableError {
  readonly reason_code = ReasonCode.Conflict;   // type: 1003

  constructor(message: string) {
    super(message);
  }
}
```

> `readonly reason_code = ReasonCode.X` gives each property a **literal type** (`1001`), not
> `number` — `ReasonCode` is declared `as const`, and a `readonly` property keeps its
> initializer's literal type. That's what lets TypeScript narrow `reason_code` in type guards.
> Never write `ReasonCode.X as const` here: `as const` on a property access is TS1355, a
> compile error.

---

## typedErrorMapper — `src/middleware/typedErrorMapper.ts`

Registered once in `loadApp()` after `setNotFoundHandler` (see `reference/service-app.md` for
the surrounding wiring). This is the **only** place that maps error class to HTTP status — no
route handler contains `instanceof` or status logic.

```typescript
import type {
  FastifyBaseLogger,
  FastifyInstance,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { NotFoundError, DomainValidationError, ConflictError } from '../errors/domain.js';
import { ReasonCode } from '../errors/codes.js';
import type { ErrorEnvelope, ValidationErrorEnvelope } from '../errors/types.js';

function envelope(err: { message: string; reason_code: number }): ErrorEnvelope {
  return { success: false, message: err.message, reason_code: err.reason_code };
}

// Generic over the logger type for the same reason as enforceRouteSchemas() in
// reference/service-app.md: loadApp()'s instance carries pino's Logger type, a bare Fastify()
// in tests carries FastifyBaseLogger, and exactOptionalPropertyTypes makes them incompatible.
export function registerErrorMapper<L extends FastifyBaseLogger>(
  app: FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, L>,
): void {
  app.setErrorHandler((error, request, reply) => {
    // Every branch replies through respond(), so the log level follows the status: a 4xx is
    // the caller's mistake and routine (warn); a 5xx is ours and is what alerts fire on (error).
    function respond(status: number, body: ErrorEnvelope | ValidationErrorEnvelope) {
      if (status >= 500) {
        request.log.error({ err: error, status }, 'Request failed');
      } else {
        request.log.warn({ err: error, status }, 'Request rejected');
      }
      return reply.status(status).send(body);
    }

    if (error instanceof NotFoundError) {
      return respond(404, envelope(error));
    }

    if (error instanceof DomainValidationError) {
      const body: ValidationErrorEnvelope | ErrorEnvelope = error.validation_errors
        ? { ...envelope(error), validation_errors: [...error.validation_errors] }
        : envelope(error);
      return respond(400, body);
    }

    if (error instanceof ConflictError) {
      return respond(409, envelope(error));
    }

    // Fastify's own schema validation (body/params/querystring/headers). The Zod type provider
    // raises a FastifyError — NOT a DomainValidationError — so without this branch every
    // invalid request would hit the 500 fallback. Each entry is already flattened into
    // Fastify's shape (instancePath/keyword/message); map it to the same ValidationIssue that
    // toValidationIssues() produces, so clients can't tell which layer rejected the input.
    // `message` is optional in Fastify's type; the Zod provider always sets it.
    if (hasZodFastifySchemaValidationErrors(error)) {
      return respond(400, {
        success: false,
        message: 'Validation failed',
        reason_code: ReasonCode.ValidationFailed,
        validation_errors: error.validation.map((v) => ({
          path: v.instancePath,
          code: v.keyword,
          message: v.message ?? v.keyword,
        })),
      } satisfies ValidationErrorEnvelope);
    }

    // Any other 4xx Fastify raises before a handler runs — malformed JSON (400), body too
    // large (413), unsupported content type (415). Fastify sets statusCode on these; the
    // ExtendableError classes never do, so this can't capture a domain error. A 5xx
    // statusCode deliberately falls through to the fallback below. `error` is `unknown` in
    // Fastify 5's setErrorHandler types, so narrow before reading statusCode/message.
    if (
      error instanceof Error &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      return respond(error.statusCode, {
        success: false,
        message: error.message,
        reason_code: ReasonCode.RequestRejected,
      } satisfies ErrorEnvelope);
    }

    // Fallback — 500. Not a formality: this is what guarantees a genuine bug (a TypeError
    // from your own code, an unguarded null) still surfaces as a plain 500 instead of being
    // absorbed or misreported. Anything not explicitly classified above drops through here.
    return respond(500, {
      success: false,
      message: 'Internal server error',
      reason_code: ReasonCode.InternalError,
    } satisfies ErrorEnvelope);
  });
}
```

> A service proxying an upstream HTTP API adds four more branches to this function — see
> `reference/service-clients.md`.

---

## Route Handler Pattern

Handlers **throw** custom error classes. They never construct error responses.

```typescript
// ✅ Correct — throw; typedErrorMapper owns status + envelope
app.get(
  '/workitems/:id',
  { schema: { params: WorkItemIdParamSchema, response: { 200: WorkItemSchema } } },
  async (request) => {
    const item = await service.getById(workItemIdFrom(request.params.id));
    // service throws NotFoundError if not found — propagates to typedErrorMapper
    return item;
  },
);
```

> Every route declares `schema.response` — `enforceRouteSchemas()` (`reference/service-app.md`)
> fails `app.ready()` for any route without one.

`throw err` is the Fastify equivalent of Express's `next(err)` — Fastify routes the thrown error
to `setErrorHandler` automatically.

---

## Two Accepted Validation Shapes

Both apply only when automatic Fastify/Zod validation isn't enough — cross-field rules, partial
updates, a shape that doesn't map cleanly onto `{ schema: { body: ... } }`. Pick one per handler;
**either way, raw Zod never appears in the handler body.**

### Shape A — parse-and-throw: `src/validation/<feature>-request.ts`

Takes `unknown`, returns a typed DTO, throws `DomainValidationError` on failure. The handler
never branches — same throw-based shape as every other failure path in this skill.

```typescript
// src/validation/update-work-item-request.ts
import { z } from 'zod';
import { DomainValidationError } from '../errors/domain.js';
import { toValidationIssues } from '../errors/helpers.js';

const UpdateWorkItemRequestSchema = z.object({
  title: z.string().min(1).max(200).optional(),
});

// Inferred, never hand-written — a hand-written twin drifts from the schema.
export type UpdateWorkItemRequest = z.infer<typeof UpdateWorkItemRequestSchema>;

export function parseUpdateWorkItemRequest(input: unknown): UpdateWorkItemRequest {
  const parsed = UpdateWorkItemRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainValidationError(
      'Invalid update work item request',
      toValidationIssues(parsed.error.issues),
    );
  }
  return parsed.data;
}
```

```typescript
app.patch('/workitems/:id', ..., async (request) => {
  const dto = parseUpdateWorkItemRequest(request.body); // throws DomainValidationError → 400
  return service.update(workItemIdFrom(request.params.id), dto);
});
```

> `PATCH`/`service.update()` are illustrative — the canonical `IWorkItemService`
> (`reference/service-domain.md`) has only `listAll`/`getById`/`create`/`delete`.

### Shape B — safeParse + sendValidationError

`sendValidationError` (`src/errors/helpers.ts`) is the one sanctioned way to reply inline for a
validation failure. The schema lives in the feature's `validation-schema/` file (see
`reference/service-implementation.md`), never inline in the handler.

```typescript
// src/errors/helpers.ts
import type { FastifyReply } from 'fastify';
import type { ZodIssue } from 'zod';
import { ReasonCode } from './codes.js';
import type { ValidationErrorEnvelope, ValidationIssue } from './types.js';

// Zod issues → envelope shape. Same JSON-pointer path format fastify-type-provider-zod uses
// for its own validation errors, so manual and automatic validation look identical.
export function toValidationIssues(issues: readonly ZodIssue[]): ValidationIssue[] {
  return issues.map((issue) => ({
    path: `/${issue.path.map(String).join('/')}`,
    code: issue.code,
    message: issue.message,
  }));
}

export function sendValidationError(
  reply: FastifyReply,
  issues: readonly ZodIssue[],
): ReturnType<FastifyReply['send']> {
  return reply.status(400).send({
    success: false,
    message: 'Validation failed',
    reason_code: ReasonCode.ValidationFailed,
    validation_errors: toValidationIssues(issues),
  } satisfies ValidationErrorEnvelope);
}
```

```typescript
// UpdateWorkItemSchema imported from validation-schema/work-items.schema.js
const parsed = UpdateWorkItemSchema.safeParse(request.body);
if (!parsed.success) return sendValidationError(reply, parsed.error.issues);
```

**Choosing:** default to Shape A — it keeps every handler on the same "throw, never branch on
failure" shape as the rest of the skill. Reach for Shape B only when the handler genuinely needs
the `safeParse` result object itself (e.g. reading `parsed.data` differently depending on which
optional fields were present), not merely to validate-then-proceed.

---

## handleXError — Upstream Failure Pattern

For each external dependency, create a normaliser that throws an `ExtendableError` subclass.
Name it `handleXError` where X is the upstream (e.g. `handleStripeError`).

```typescript
// src/errors/domain.ts — alongside the other error classes
export class UpstreamError extends ExtendableError {
  readonly reason_code = ReasonCode.UpstreamFailure;

  constructor(upstream: string, cause: unknown) {
    super(`${upstream} request failed`);
    this.cause = cause;
  }
}

// src/services/payment.service.ts
async charge(amount: number): Promise<void> {
  try {
    await stripeClient.charge({ amount });
  } catch (err) {
    this.log.error({ err }, 'Stripe charge failed');
    throw new UpstreamError('Stripe', err); // always throws — typedErrorMapper returns 500
  }
}
```

The route handler needs no knowledge of Stripe-specific error shapes — it lets the error
propagate to `typedErrorMapper`.

> This is the lightweight shape: every upstream failure becomes one 500. A service that needs
> 4xx passthrough, 502s, and circuit breaking uses `classifyUpstreamError()` instead — a
> deliberately different name for deliberately different behavior. See
> `reference/service-clients.md`; don't mix the two for the same upstream.

---

## Forbidden Patterns

```typescript
// ❌ Ad-hoc inline 4xx — the named anti-pattern
return reply.status(404).send({
  type: 'https://tools.ietf.org/html/rfc7807',
  title: 'Work item not found',
  status: 404,
  instance: request.url,
});

// ❌ RFC 7807 ProblemDetails shape (type/title/status/instance), in a response body or as a
// ProblemDetailsSchema in a route's response schema — superseded by ErrorEnvelope

// ❌ statusFor() switch in route files — maps error.kind to status code per route
function statusFor(error: AppError): number {
  switch (error.kind) { case 'NotFound': return 404; ... }
}

// ❌ instanceof check in a route handler — belongs in typedErrorMapper only
if (result.error instanceof NotFoundError) {
  return reply.status(404).send(...);
}

// ❌ Naked envelope construction — bypasses the helper contract
return reply.status(400).send({ success: false, message: '...', reason_code: 1002 });
// Use sendValidationError() or throw DomainValidationError instead.
```
