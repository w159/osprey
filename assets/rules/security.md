# Security

All new endpoints require auth unless explicitly marked public. All user input is validated before use.

## Authentication Architecture

```
Browser/Client
    |
    |-- /auth/login ------> Auth Server (OAuth2 / OIDC)
    |                            |
    |   <- Access Token (JWT)    |  15-minute TTL
    |   <- Refresh Token         |  7-30 day TTL, httpOnly + Secure + SameSite=Strict cookie
    |
    +-- /api/v1/* ----------> API Gateway -> Validate JWT -> Service
```

Access tokens: 15 minutes. Refresh tokens: `httpOnly`, `Secure`, `SameSite=Strict` cookie. Never `localStorage`.

## JWT Validation (Every Protected Route)

```typescript
import { jwtVerify, createRemoteJWKSet } from "jose";

const JWKS = createRemoteJWKSet(new URL(`${process.env.AUTH_ISSUER}/.well-known/jwks.json`));

export async function requireAuth(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");
  if (!token) return res.status(401).json({ error: { code: "UNAUTHENTICATED" } });

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer:   process.env.AUTH_ISSUER,
      audience: process.env.AUTH_AUDIENCE,
    });
    req.user = { id: payload.sub, email: payload.email, roles: payload.roles ?? [], orgId: payload.org_id };
    next();
  } catch {
    return res.status(401).json({ error: { code: "TOKEN_INVALID" } });
  }
}
```

## Authorization - RBAC + ABAC

```typescript
// Role -> Permission matrix
const ROLE_PERMISSIONS = {
  admin:  { users: ["read","create","update","delete"], reports: ["read","export"] },
  member: { users: ["read"], reports: ["read","export"] },
  viewer: { users: ["read"], reports: ["read"] },
};

// RBAC check
export function can(user, action, resource) {
  const perms = user.roles.flatMap(r => ROLE_PERMISSIONS[r]?.[resource] ?? []);
  return perms.includes(action);
}

// ABAC check - org scope + ownership
export function canWithContext(user, action, resource, { ownerId, orgId }) {
  if (user.roles.includes("admin")) return true;
  if (orgId && orgId !== user.orgId) return false;
  if (action === "update" || action === "delete") {
    return ownerId === user.id || can(user, action, resource);
  }
  return can(user, action, resource);
}
```

## Rate Limiting

Per-user, per-endpoint, backed by Redis sliding window. 100 requests per user per minute is a reasonable default. Return 429 with `Retry-After` header.

## Secrets Management

- Never hardcode secrets or env-specific values
- Never bake secrets into Docker images
- Use Vault, AWS Secrets Manager, or Azure Key Vault for runtime injection
- `.env` at project root for local dev only - never committed
- `.env.example` committed with all keys, no values, explanatory comments

## Input Sanitization Checklist

- All query parameters validated before use
- All body fields validated against a schema (Pydantic / Zod)
- File uploads: type check, size limit, scan for malware if possible
- SQL: parameterized queries only, never string interpolation
- User-supplied content rendered in HTML: escape or use a safe renderer

## Dependency Scanning

Run on every CI build:
- `yarn npm audit --level moderate`
- `pip-audit` or `uv pip check`
- Fail the build on high/critical CVEs

## Compliance Context (Henssler)

Henssler Financial is regulated under FTC Safeguards Rule, SEC Reg S-P, GLBA, and the Investment Advisers Act. Frame vendor assessments, policy work, and any communication that could reach an examiner accordingly. Compliance framing is not optional in this environment.
