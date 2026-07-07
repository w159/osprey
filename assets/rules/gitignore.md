# .gitignore - Zero-Trust Allowlist Methodology

This rule applies whenever creating or modifying a `.gitignore` file.

## Core Philosophy

- **Deny by default.** Everything is ignored unless explicitly allowed.
- **Allowlist intentionally.** Each tracked folder is added on purpose, not by accident.
- **Re-exclude secrets and build artifacts last.** Later rules win in `.gitignore`. Secret/build re-exclusions must come after the allowlist or they leak through a broad include.
- **Assume hostile defaults.** If a contributor drops a `.env`, key, token, or credential file anywhere in the tree, the default behavior is to ignore it, not track it.

## Required Structure (in this exact order - ordering is load-bearing)

### 1. Deny everything first

```gitignore
*
/**
/.*
/.*/
.DS_Store
```

### 2. Global sensitive-file protection

```gitignore
# Env files
.env
.env.*
!.env.template
!.env.example
!.env.sample

# Keys and certs
*.key
*.pem
*.p12
*.pfx
*.crt
*.cer
*.der
*.asc
*.gpg
id_rsa
id_ed25519
*_rsa
*_ed25519

# Generic secret markers
*.secret
*.secrets
secrets.json
secrets.yaml
credentials.json
**/secrets/

# Cloud credentials
.aws/
.azure/
.gcloud/
gcloud-key.json
service-account*.json
firebase-adminsdk*.json

# History and token files
.netrc
.npmrc
.pypirc
.bash_history
.zsh_history
*.tfstate
*.tfstate.*
.terraform/

# Dump / backup leaks
*.sql
*.dump
*.bak
*.backup
*.orig
```

### 3. Allowlisted project content

Add `!path/` and `!path/**` pairs for every folder the project actually tracks. Always include at minimum:

```gitignore
# Repo / meta
!.gitignore
!.gitattributes
!README.md
!LICENSE
!CHANGELOG.md

# CI/CD
!.github/
!.github/**
```

Then add project-specific allowlist entries.

**Rule:** Never use a bare `!folder` without also adding `!folder/**`. Git will not recurse into an ignored parent without both lines.

### 4. Re-exclude generated artifacts (MUST come after allowlist)

```gitignore
# Node / TypeScript
**/node_modules/
**/dist/
**/build/
**/.next/
**/.nuxt/
**/.cache/
**/*.tsbuildinfo
**/coverage/

# Python
**/__pycache__/
**/*.py[cod]
**/.venv/
**/.venv.nosync.noindex/
**/venv/
**/.pytest_cache/
**/.mypy_cache/
**/.ruff_cache/

# Per-folder env re-exclusions (one block per tracked app)
# frontend/.env
# frontend/.env.*
# !frontend/.env.example

# OS / editor noise
**/.DS_Store
Thumbs.db
**/.idea/
**/.vscode/
!**/.vscode/settings.json.example
**/*.swp
```

### 5. Pre-commit footer

```gitignore
# Pre-commit verification:
#   1. git status                                 # nothing unexpected staged?
#   2. git check-ignore -v .env                   # confirm secrets are ignored
#   3. git ls-files | grep -E '\.(env|key|pem)$'  # confirm no secrets tracked
#   4. git diff --cached                          # review staged content
# If ANY secret-like file appears in steps 1, 3, or 4 - STOP and investigate.
```

## Self-Check Before Generating

- Section 1 (deny-all) precedes every `!` rule
- Every `!path/` has a paired `!path/**`
- Every tracked app folder has `path/.env` and `path/.env.*` re-exclusion below the allowlist, plus `!path/.env.example`
- No `!*.env` or `!**/.env` rule exists anywhere
- Header comment and pre-commit checklist footer are present

## When in Doubt

Ignore it. It is always cheaper to add an allowlist entry later than to rotate a leaked credential.
