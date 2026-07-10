// Shared types for the osprey engine. The canonical shapes mirror the proven
// Python reference implementation in assets/scripts/ (agent_assets.py et al.)
// so existing registries and mcp.json files keep working unchanged.

export type TargetId = "claude" | "codex" | "copilot" | "opencode" | "pi" | "vscode";

export const KNOWN_TARGETS: TargetId[] = [
  "claude",
  "codex",
  "copilot",
  "opencode",
  "pi",
  "vscode",
];

export type Transport = "stdio" | "http";

/** Canonical intermediate representation of one MCP server. */
export interface McpServerIR {
  id: string;
  description: string;
  transport: Transport;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  remote: {
    url: string;
    headers: Record<string, string>;
    bearerTokenEnvVar: string | null;
    oauth?: unknown;
  } | null;
  toolAllow: string[];
  enabled: boolean;
  targets: { exclude: TargetId[] };
}

export interface RegistryEntry {
  id: string;
  /** Path relative to the assets dir, e.g. "agents/code-reviewer.md" or "skills/refactor" */
  source: string;
  tools?: string[];
  display_name?: string;
}

export interface Registry {
  agents: RegistryEntry[];
  skills: RegistryEntry[];
  commands: RegistryEntry[];
  hooks: RegistryEntry[];
}

export type SyncMode = "symlink" | "copy";

export interface AgentTargetConfig {
  enabled: boolean;
  mode?: SyncMode;
  /**
   * Extra wholesale links beyond the built-in classes: home-relative path ->
   * workspace-relative source (dir or file). Lets osprey own surfaces like
   * plugins/, hooks/, rules/, or CLAUDE.md for agents that load them.
   */
  extraLinks?: Array<{ home: string; source: string }>;
}

/** osprey.json — the git-tracked workspace configuration. */
export interface OspreyConfig {
  assetsDir: string;
  registryFile: string;
  mcpSource: string;
  targets: Partial<Record<TargetId, AgentTargetConfig>>;
  /** "add-only" never overwrites existing MCP entries; "upsert" replaces canonical ids. */
  mcpMerge: "add-only" | "upsert";
  /** Directory the `osprey` launcher shim is installed into (default ~/.local/bin). */
  shimDir?: string;
}

export interface Problem {
  severity: "error" | "warning" | "info";
  code: string;
  path: string;
  detail: string;
}

export interface PlanAction {
  kind:
    | "mkdir"
    | "symlink"
    | "unlink"
    | "copy"
    | "backup"
    | "write"
    | "merge-mcp"
    | "merge-config"
    | "noop";
  target: string;
  detail: string;
}

export interface SyncPlan {
  targetId: TargetId;
  actions: PlanAction[];
  problems: Problem[];
}
