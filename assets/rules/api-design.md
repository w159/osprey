# API Design

## REST Conventions

```
Resource   Verb    Path                       Purpose
--------   ------  -------------------------  --------------------------------
List       GET     /api/v1/users              ?page&limit&sort&filter
Create     POST    /api/v1/users
Get        GET     /api/v1/users/:id
Update     PATCH   /api/v1/users/:id          Partial updates only
Replace    PUT     /api/v1/users/:id          Full replacement
Delete     DELETE  /api/v1/users/:id
Bulk       POST    /api/v1/users/bulk
```

Always version APIs (`/api/v1/`). Breaking changes get a new version. Never modify an existing versioned endpoint in a breaking way.

## Error Envelope

All errors use this exact shape:

```json
{
  "error": {
    "code":    "VALIDATION_FAILED",
    "message": "One or more fields are invalid.",
    "details": [{ "field": "email", "message": "Must be a valid email address." }],
    "traceId": "01HXY9Z..."
  }
}
```

Standard error codes: `VALIDATION_FAILED`, `NOT_FOUND`, `CONFLICT`, `FORBIDDEN`, `UNAUTHENTICATED`, `RATE_LIMITED`, `INTERNAL_ERROR`

HTTP status mapping: 400 validation, 401 auth required, 403 forbidden, 404 not found, 409 conflict, 429 rate limited, 500 internal.

## Success Envelope

```json
{
  "data":  { ... },
  "meta":  { "page": 1, "limit": 25, "total": 342, "hasMore": true }
}
```

Always include `meta` on paginated responses. Use cursor-based pagination for large datasets - offset pagination degrades at scale.

## Input Validation

Validate at every trust boundary. Never trust client data. Never trust inter-service data.

Python (Pydantic v2):
```python
class CreateUserRequest(BaseModel):
    email:    EmailStr
    name:     str = Field(min_length=2, max_length=100)
    role:     UserRole = UserRole.member

    @field_validator("name")
    @classmethod
    def strip_name(cls, v: str) -> str:
        return v.strip()
```

TypeScript (Zod):
```typescript
const createUserSchema = z.object({
  email: z.string().email("Enter a valid email address"),
  name:  z.string().min(2).max(100),
  role:  z.enum(["admin", "member", "viewer"]),
});
```

## Typed Error Classes

```typescript
export class AppError extends Error {
  constructor(
    public readonly code:    string,
    public readonly message: string,
    public readonly status:  number,
    public readonly details?: unknown
  ) { super(message); }
}

export class ValidationError  extends AppError { constructor(d?: unknown) { super("VALIDATION_FAILED", "Validation failed.", 400, d); } }
export class NotFoundError    extends AppError { constructor(r = "Resource") { super("NOT_FOUND", `${r} not found.`, 404); } }
export class ConflictError    extends AppError { constructor(m: string) { super("CONFLICT", m, 409); } }
export class ForbiddenError   extends AppError { constructor() { super("FORBIDDEN", "Access denied.", 403); } }
```

## SSE / Long-Running Operations

For operations taking more than 3 seconds, stream progress via SSE:

```typescript
// Event shapes the backend must emit
interface StepProgressEvent  { type: "step_update"; stepId: string; status: StepStatus; detail?: string; }
interface OperationComplete  { type: "complete"; result?: unknown; }
interface OperationError     { type: "error"; stepId: string; message: string; }
interface CancellationAck    { type: "cancelled"; }
```

See `progress-feedback.md` for the full UI pattern.

## Security Headers

Every response:

```
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
Content-Security-Policy: default-src 'self'; frame-ancestors 'none'; upgrade-insecure-requests
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
```
