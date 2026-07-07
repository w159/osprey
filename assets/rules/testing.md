# Testing

Tests are part of the same commit as the feature. Not a follow-up. Not "later."

## Test Pyramid

```
          +--------------------+
          |   E2E / Browser    |  10% - Playwright, critical user flows only
          +--------------------+
          | Integration Tests  |  20% - DB + service layer, real Redis
          +--------------------+
          |   Unit Tests       |  70% - services, utils, domain logic
          +--------------------+
```

## Coverage Thresholds (Enforced in CI)

```json
{
  "lines":      85,
  "functions":  85,
  "branches":   75,
  "statements": 85
}
```

## Unit Test Pattern

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUserRepo = {
  findByEmail: vi.fn(),
  create:      vi.fn(),
};

describe("UserService.createUser", () => {
  let svc: UserService;
  beforeEach(() => {
    vi.clearAllMocks();
    svc = new UserService(mockUserRepo as any);
  });

  it("creates a user when email does not exist", async () => {
    mockUserRepo.findByEmail.mockResolvedValue(null);
    mockUserRepo.create.mockResolvedValue({ id: "1", email: "a@test.com" });
    const result = await svc.createUser({ email: "a@test.com", name: "Test", role: "member" });
    expect(result.id).toBe("1");
    expect(mockUserRepo.create).toHaveBeenCalledOnce();
  });

  it("throws CONFLICT when email already exists", async () => {
    mockUserRepo.findByEmail.mockResolvedValue({ id: "99" });
    await expect(svc.createUser({ email: "a@test.com", name: "Test", role: "member" }))
      .rejects.toMatchObject({ code: "CONFLICT" });
  });
});
```

## Integration Test Pattern

```typescript
describe("POST /api/v1/users", () => {
  let app: Express;

  beforeAll(async () => { await setupTestDb(); app = createTestServer(); });
  afterAll(async () => { await cleanupTestDb(); });

  it("returns 201 with created user", async () => {
    const res = await supertest(app)
      .post("/api/v1/users")
      .set("Authorization", `Bearer ${testJwt}`)
      .send({ email: "new@test.com", name: "New User", role: "member" });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email: "new@test.com" });
  });
});
```

## Accessibility Testing

```typescript
import AxeBuilder from "@axe-core/playwright";

test("has no axe violations", async ({ page }) => {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toHaveLength(0);
});
```

## Test Quality Rules

- Unit tests never hit real DB or network - mock at the repository boundary
- Each test has one logical assertion (multiple `expect` calls fine if they test one behavior)
- Test names describe behavior: "throws CONFLICT when email already exists" not "test 2"
- No `TODO: add test` comments in production code - write the test or open a tracked issue
- Finding with no reproducing test is not yet real - write the failing test first

## NinjaOne PowerShell Script Pattern (CHECK / SET / VERIFY)

For NinjaOne-deployed remediation scripts:

```powershell
# CHECK
$current = Get-ItemProperty ...
if ($current -eq $desired) {
    Write-Output "COMPLIANT: already set correctly"
    exit 0
}

# SET
Set-ItemProperty ... -Value $desired

# VERIFY
$after = Get-ItemProperty ...
if ($after -eq $desired) {
    Write-Output "REMEDIATED: set to correct value"
    exit 0
} else {
    Write-Output "FAILED: could not set value"
    exit 1
}
```

Scripts must be idempotent, use exit 0/1 signaling, and write to `complianceAudit` custom field for NinjaOne reporting.
