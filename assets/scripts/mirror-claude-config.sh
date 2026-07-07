#!/usr/bin/env bash
#
# mirror-claude-config.sh
# Mirror this machine's Claude Code setup onto a remote host -- by INSTALLING,
# not copying. The personal config lives in a git repo (agentic-tools) and is
# surfaced into ~/.claude via symlinks; marketplace plugins/MCP servers are
# installed with the claude CLI.
#
# What it does on the remote (idempotent):
#   1. Push this machine's agentic-tools working tree into a bare repo over SSH
#      (git stash create snapshot -- your local history/working tree untouched),
#      then check it out to ~/agentic-tools.
#   2. Recreate the ~/.claude symlink architecture pointing into ~/agentic-tools
#      (whole-dir links: commands/hooks/rules/scripts; per-item links under
#      skills/ and agents/). Exactly mirrors this device. Never copies symlinks.
#   3. Place the few REAL files that have no other source: CLAUDE.md,
#      settings.json, settings.local.json, statusline-command.sh, and the local
#      gitkraken marketplace.
#   4. Translate hardcoded /Users/jerry paths in the settings to the remote home.
#   5. Install marketplaces, plugins, and MCP servers via the claude CLI.
#
# Local symlinks in ~/.claude are READ ONLY here and are never modified.
#
# Usage:
#   ./mirror-claude-config.sh [--dry-run]
#   REMOTE=user@host ./mirror-claude-config.sh
#
set -euo pipefail

REMOTE="${REMOTE:-yoda@jm-dev.tail80802c.ts.net}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

AT="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Coding/agentic-tools"
LC="$HOME/.claude"
REMOTE_BARE="agentic-tools.git"   # relative to remote $HOME
REMOTE_GIT_URL="$REMOTE:$REMOTE_BARE"

log()  { printf '\033[1;36m[mirror]\033[0m %s\n' "$*" >&2; }
warn() { printf '\033[1;33m[warn]\033[0m   %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[error]\033[0m  %s\n' "$*" >&2; exit 1; }

[ -d "$AT/.git" ] || die "agentic-tools git repo not found at: $AT"

# --- Discover the EXACT symlink layout to replicate (read-only, dynamic) -------
# Any ~/.claude symlink whose target resolves under the agentic-tools repo is
# recreated on the remote, pointing into ~/agentic-tools at the SAME sub-path.
# This is robust to which entries are currently symlinked vs real (the layout is
# actively migrating toward all-symlinks). Dangling links are skipped.
shopt -s nullglob
LINK_REL=()   # path under ~/.claude
LINK_TGT=()   # corresponding target path relative to the repo root
add_link() {  # $1 = path relative to ~/.claude
  local p="$LC/$1" tgt
  [ -L "$p" ] || return 0
  tgt="$(readlink "$p")"
  case "$tgt" in "$AT"/*) ;; *) return 0 ;; esac   # only links into agentic-tools
  [ -e "$p" ] || { warn "dangling link skipped: .claude/$1"; return 0; }
  LINK_REL+=("$1"); LINK_TGT+=("${tgt#"$AT"/}")
}
# Do not replicate these even if linked locally:
#  - plugins/projects/todos/... : claude-runtime-owned; must stay real so
#    `claude plugin install` / `claude mcp add` can write into them.
#  - context-mode : machine-specific session/content databases (100MB+ each,
#    committed into the repo). The remote gets context-mode via plugin install,
#    so this data is neither needed nor wanted there.
RUNTIME_OWNED=" plugins projects todos statsig shell-snapshots ide context-mode "
for p in "$LC"/*; do
  name="$(basename "$p")"
  case "$RUNTIME_OWNED" in *" $name "*) [ -L "$p" ] && warn "not replicating runtime-owned symlink: .claude/$name"; continue ;; esac
  if [ -L "$p" ]; then
    add_link "$name"
  elif [ -d "$p" ] && { [ "$name" = skills ] || [ "$name" = agents ]; }; then
    for c in "$p"/*; do [ -L "$c" ] && add_link "$name/$(basename "$c")"; done
  fi
done

# Real files/dirs with no installable or repo source -- placed verbatim.
# (settings carry hardcoded paths that get translated, so they must be real.)
REAL_FILES=()
for rel in ".claude/settings.json" ".claude/settings.local.json" \
           ".claude/statusline-command.sh" ".claude/plugins/marketplaces/gitkraken"; do
  if [ -e "$HOME/$rel" ] && [ ! -L "$HOME/$rel" ]; then REAL_FILES+=("$rel"); else warn "real file absent/symlinked, skipping: $rel"; fi
done

log "layout: ${#LINK_REL[@]} symlinks into repo, ${#REAL_FILES[@]} real files to place"

# --- Build the remote symlink commands (baked from the local layout) -----------
LINK_CMDS="mkdir -p \"\$HOME/.claude/skills\" \"\$HOME/.claude/agents\""$'\n'
for i in "${!LINK_REL[@]}"; do
  rel="${LINK_REL[$i]}"; tgt="${LINK_TGT[$i]}"
  LINK_CMDS+="mkdir -p \"\$(dirname \"\$HOME/.claude/$rel\")\""$'\n'
  LINK_CMDS+="if [ -e \"\$HOME/.claude/$rel\" ] && [ ! -L \"\$HOME/.claude/$rel\" ]; then mv \"\$HOME/.claude/$rel\" \"\$HOME/.claude/$rel.pre-mirror.bak\"; fi"$'\n'
  LINK_CMDS+="ln -sfn \"\$HOME/agentic-tools/$tgt\" \"\$HOME/.claude/$rel\""$'\n'
done

# --- Remote configuration script (login shell; claude/node/uvx/npx on PATH) ----
read -r -d '' REMOTE_CFG <<REMOTE_EOF || true
set -uo pipefail
echo "[remote] HOME=\$HOME  claude=\$(command -v claude || echo MISSING)"

# 2) Check out the pushed repo.
rm -rf "\$HOME/agentic-tools"
git clone -q "\$HOME/$REMOTE_BARE" "\$HOME/agentic-tools"
echo "[remote] checked out \$(git -C "\$HOME/agentic-tools" rev-parse --short HEAD) to ~/agentic-tools"

# 3) Recreate the ~/.claude symlink architecture into the clone.
$LINK_CMDS

# 4) Translate hardcoded macOS paths in the transferred settings to remote \$HOME.
for f in "\$HOME/.claude/settings.json" "\$HOME/.claude/settings.local.json"; do
  [ -f "\$f" ] || continue
  perl -0777 -i -pe '
    my \$at = \$ENV{HOME}."/agentic-tools";
    s{/Users/jerry/Library/Mobile Documents/com~apple~CloudDocs/Coding/agentic-tools}{\$at}g;
    s{/Users/jerry/\.claude}{\$ENV{HOME}/.claude}g;
    s{/Users/jerry}{\$ENV{HOME}}g;
  ' "\$f" && echo "[remote] path-translated \$f"
done

# 5) Marketplaces (idempotent; existing entries error out harmlessly).
claude plugin marketplace add anthropics/claude-code || true
claude plugin marketplace add warpdotdev/claude-code-warp || true
claude plugin marketplace add mksglu/claude-context-mode || true
claude plugin marketplace add thedotmack/claude-mem || true
claude plugin marketplace add nextlevelbuilder/ui-ux-pro-max-skill || true
claude plugin marketplace add https://github.com/anthropics/claude-plugins-official.git || true
claude plugin marketplace add "\$HOME/.claude/plugins/marketplaces/gitkraken" || true
claude plugin marketplace update || true

# Plugins (scopes preserved from the source machine).
claude plugin install -s project claude-mem@thedotmack || true
claude plugin install -s project context-mode@context-mode || true
claude plugin install -s project context7@claude-plugins-official || true
claude plugin install -s project pyright-lsp@claude-plugins-official || true
claude plugin install -s project superpowers@claude-plugins-official || true
claude plugin install -s user gitkraken-hooks@gitkraken || true
claude plugin install -s user typescript-lsp@claude-plugins-official || true
claude plugin install -s user ui-ux-pro-max@ui-ux-pro-max-skill || true
claude plugin install -s user warp@claude-code-warp || true

# MCP servers (remove-then-add for idempotency).
claude mcp remove context7   || true
claude mcp remove serena     || true
claude mcp remove claude-mem || true
claude mcp add context7 -- npx -y @upstash/context7-mcp
claude mcp add serena -- uvx --from git+https://github.com/oraios/serena serena start-mcp-server --context claude-code
claude mcp add claude-mem -- node "\$HOME/.claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs"

echo "[remote] ---- plugin list ----"; claude plugin list || true
echo "[remote] ---- mcp list ----";    claude mcp list || true
REMOTE_EOF

# --- Capture exact working-tree snapshot (does NOT touch your repo) -------------
# stash create makes a dangling commit of tracked modifications; untracked junk
# (the iCloud "name 2.py" conflict copies) is excluded. Falls back to HEAD.
SNAP="$(git -C "$AT" stash create 2>/dev/null || true)"
[ -n "$SNAP" ] || SNAP="$(git -C "$AT" rev-parse HEAD)"

# Build a FILTERED commit containing only the config paths the symlinks need
# (top-level component of each link target). This excludes the 100MB+ session
# DBs and the rest of the 3.5GB tree -- the push is a few MB, not 507MB.
NEEDED=()
for t in "${LINK_TGT[@]}"; do NEEDED+=("${t%%/*}"); done
IFS=$'\n' NEEDED=($(printf '%s\n' "${NEEDED[@]}" | sort -u)); unset IFS

FIDX="$(mktemp -t claude-mirror-idx.XXXXXX)"; rm -f "$FIDX"
for path in "${NEEDED[@]}"; do
  typ="$(GIT_INDEX_FILE="$FIDX" git -C "$AT" cat-file -t "$SNAP:$path" 2>/dev/null)" || { warn "not in snapshot: $path"; continue; }
  if [ "$typ" = tree ]; then
    GIT_INDEX_FILE="$FIDX" git -C "$AT" read-tree --prefix="$path/" "$SNAP:$path"
  else
    mode="$(git -C "$AT" ls-tree "$SNAP" "$path" | awk '{print $1}')"
    sha="$(git -C "$AT" rev-parse "$SNAP:$path")"
    GIT_INDEX_FILE="$FIDX" git -C "$AT" update-index --add --cacheinfo "$mode,$sha,$path"
  fi
done
FTREE="$(GIT_INDEX_FILE="$FIDX" git -C "$AT" write-tree)"
SNAP="$(git -C "$AT" commit-tree "$FTREE" -m "claude config mirror snapshot")"
rm -f "$FIDX"
log "filtered snapshot commit: $SNAP (paths: ${NEEDED[*]})"

# --- Pack the real files (all local-disk, no symlinks, no iCloud) --------------
TMP_TAR="$(mktemp -t claude-realfiles.XXXXXX).tgz"
trap 'rm -f "$TMP_TAR"' EXIT
tar -czf "$TMP_TAR" -C "$HOME" "${REAL_FILES[@]}"
log "real-files archive: $(du -h "$TMP_TAR" | cut -f1)"

if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY RUN -- no remote changes."
  log "Would push snapshot $SNAP -> $REMOTE_GIT_URL (refs/heads/master)"
  log "Real files to place:"; printf '    %s\n' "${REAL_FILES[@]}"
  log "Remote symlinks to (re)create:"
  printf '%s' "$LINK_CMDS" | grep '^ln ' | sed 's/^/    /'
  log "Remote config script:"
  printf '%s\n' "$REMOTE_CFG" | sed 's/^/    /'
  exit 0
fi

# --- Preflight: remote reachable and runtimes present (login shell) ------------
log "preflight: checking $REMOTE ..."
ssh -o ConnectTimeout=10 "$REMOTE" 'bash -lc '\''
  ok=1; for c in claude node uvx npx perl git tar; do command -v "$c" >/dev/null 2>&1 || { echo "MISSING: $c"; ok=0; }; done
  [ "$ok" = 1 ] && echo PREFLIGHT_OK
'\''' | tee /dev/stderr | grep -q PREFLIGHT_OK || die "remote missing required tools (see MISSING above)"

# --- 1) Push the repo snapshot into a bare repo on the remote ------------------
log "creating bare repo + pushing snapshot ..."
ssh "$REMOTE" "git init -q --bare \"\$HOME/$REMOTE_BARE\""
git -C "$AT" push --force "$REMOTE_GIT_URL" "$SNAP:refs/heads/master"

# --- 3a) Transfer the real files ----------------------------------------------
log "transferring real files ..."
ssh "$REMOTE" 'tar -xzf - -C "$HOME"' < "$TMP_TAR"

# --- 2,3,4,5) Run the remote configuration (login shell) -----------------------
log "running remote configuration (checkout, symlinks, plugins, MCP) ..."
printf '%s\n' "$REMOTE_CFG" | ssh "$REMOTE" 'bash -l -s'

log "DONE -- $REMOTE mirrors this device (symlink architecture + installed plugins/MCP)."
