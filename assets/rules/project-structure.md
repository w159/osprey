# Project Structure

## Web Application Layout

```
project-root/
├── frontend/               # All client-side code
│   ├── components/
│   │   ├── ui/             # shadcn/ui primitives (never edit directly - wrap and extend)
│   │   ├── atoms/          # Stateless, pure UI - Button, Badge, Icon
│   │   ├── molecules/      # Composed atoms - FormField, SearchInput
│   │   ├── organisms/      # Complex sections with local state - DataTable, Modal
│   │   └── templates/      # Page scaffolding - DashboardLayout, AuthLayout
│   ├── pages/              # Route-level components - data fetching boundary
│   ├── hooks/              # Custom React hooks
│   ├── utils/              # Pure utility functions
│   └── assets/
├── backend/                # All server-side code
│   ├── routes/             # HTTP concerns only - request parsing, response formatting
│   ├── services/           # All business logic - no direct DB calls, no HTTP objects
│   ├── models/             # Data models and schemas
│   └── config/
├── shared/                 # Types, constants, utilities shared across both sides
│   ├── types/              # Single source of truth for shared TypeScript types
│   └── utils/              # Pure functions with no environment-specific dependencies
├── docs/
│   ├── decisions/          # Architecture Decision Records (ADRs)
│   └── glossary.md         # Business term to canonical code name mapping
├── .env                    # Never commit - real secrets
├── .env.example            # Committed template with no real values
└── README.md
```

frontend/ and backend/ are always top-level. Never mixed.

## Layered Architecture (Backend)

```
Request -> Route/Controller -> Service -> Repository -> Database
```

- Routes: parse/validate request, call service, serialize response. No business logic.
- Services: all business logic, orchestration, transaction management. No SQL.
- Repositories: all DB queries. No business logic. Returns domain objects.

## Environment Conventions

### Python
- `uv` for all package management. Never call `pip` directly.
- Virtual environments named `.venv.nosync.noindex` (iCloud safety - the suffix prevents sync)
- PEP 8, type hints on new code
- PEP 723 inline metadata scripts preferred for one-off tools (no venv folder for iCloud to sync)

### JavaScript / TypeScript
- `yarn` over `npm`. Always. node_modules churn under iCloud is destructive.
- TypeScript by default for new projects
- ESLint + Prettier respected - do not fight the config

## iCloud Hygiene - Hard Requirements

- Works primarily out of iCloud Drive (`~/Library/Mobile Documents/com~apple~CloudDocs/`)
- Never bulk-rename or bulk-move files without explicit confirmation - destructive moves cascade
- Avoid `node_modules` at all costs under iCloud paths
- `.venv.nosync.noindex` suffix is mandatory on all virtual environments
- Do not litter project root with scratch files - use `/tmp` or a gitignored `.scratch/`
- No bulk file rewrites touching more than a few dozen files in one agent step

## UI / UX

- One design system per project. Default stack: Tailwind + shadcn/ui. Never mix in MUI, Bootstrap, or Chakra.
- **Henssler brand colors**: dark green `#154734`, gold `#C49A22` - apply to every Henssler deliverable without being asked
- Central theme/tokens file for spacing, colors, typography - zero arbitrary Tailwind values
- Every user-facing state handled: loading, empty, error, success
- Inline form validation, not just on submit
- Mobile-first responsive by default

## Secrets and Config

- `.env` at project root. Never hardcode secrets or env-specific values.
- `.env.example` committed with all keys, no values, explanatory comments.
- Secrets injected at runtime via Vault, AWS Secrets Manager, or Azure Key Vault - never baked into images.

## Code Quality

- Comments explain distinct sections and non-obvious decisions
- Explicit over implicit - no clever one-liners that obscure intent
- Language-idiomatic: PEP 8 for Python, ESLint/Prettier for JS/TS
- `README.md` at root with setup instructions, run commands, architecture overview
