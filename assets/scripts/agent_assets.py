#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any


class AgentAssetError(RuntimeError):
    pass


@dataclass(frozen=True)
class Problem:
    severity: str
    code: str
    path: str
    message: str

    def as_dict(self) -> dict[str, str]:
        return {
            "severity": self.severity,
            "code": self.code,
            "path": self.path,
            "message": self.message,
        }


def load_registry(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as handle:
        registry = json.load(handle)
    for key in ("agents", "skills", "plugins"):
        if key not in registry or not isinstance(registry[key], list):
            raise AgentAssetError(f"registry missing list: {key}")
    return registry


def parse_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    if not text.startswith("---\n"):
        return {}, text
    end = text.find("\n---", 4)
    if end == -1:
        raise AgentAssetError("unterminated YAML frontmatter")
    raw = text[4:end].strip()
    body = text[end + 4 :].lstrip("\n")
    return _parse_simple_yaml(raw), body


def validate_workspace(root: Path) -> list[Problem]:
    problems: list[Problem] = []
    registry_path = root / "registry" / "active.json"
    try:
        registry = load_registry(registry_path)
    except (OSError, json.JSONDecodeError, AgentAssetError) as exc:
        return [Problem("error", "invalid_registry", str(registry_path), str(exc))]

    for agent in registry["agents"]:
        path = root / agent.get("source", "")
        if not path.is_file():
            problems.append(
                Problem(
                    "error",
                    "missing_agent",
                    str(path),
                    "active agent source is missing",
                )
            )
            continue
        try:
            meta, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        except (OSError, AgentAssetError) as exc:
            problems.append(
                Problem("error", "invalid_agent_frontmatter", str(path), str(exc))
            )
            continue
        if not body.strip():
            problems.append(
                Problem("error", "empty_agent_prompt", str(path), "agent body is empty")
            )
        if "description" not in meta and "description" not in agent:
            problems.append(
                Problem(
                    "error",
                    "missing_agent_description",
                    str(path),
                    "agent needs a description",
                )
            )

    for skill in registry["skills"]:
        path = root / skill.get("source", "") / "SKILL.md"
        if not path.is_file():
            problems.append(
                Problem(
                    "error",
                    "missing_skill",
                    str(path),
                    "active skill source is missing",
                )
            )
            continue
        try:
            meta, body = parse_frontmatter(path.read_text(encoding="utf-8"))
        except (OSError, AgentAssetError) as exc:
            problems.append(
                Problem("error", "invalid_skill_frontmatter", str(path), str(exc))
            )
            continue
        if "name" not in meta or "description" not in meta:
            problems.append(
                Problem(
                    "error",
                    "invalid_skill_metadata",
                    str(path),
                    "skill needs name and description",
                )
            )
        if not body.strip():
            problems.append(
                Problem("error", "empty_skill_body", str(path), "skill body is empty")
            )

    for plugin in registry["plugins"]:
        source = root / plugin.get("source", "")
        claude_manifest = source / ".claude-plugin" / "plugin.json"
        codex_manifest = source / ".codex-plugin" / "plugin.json"
        if not claude_manifest.is_file():
            problems.append(
                Problem(
                    "error",
                    "missing_claude_plugin_manifest",
                    str(source),
                    "active plugin needs .claude-plugin/plugin.json",
                )
            )
        if not codex_manifest.is_file():
            problems.append(
                Problem(
                    "error",
                    "missing_codex_plugin_manifest",
                    str(source),
                    "active plugin needs .codex-plugin/plugin.json",
                )
            )
        for manifest in (claude_manifest, codex_manifest):
            if manifest.is_file():
                try:
                    json.loads(manifest.read_text(encoding="utf-8"))
                except json.JSONDecodeError as exc:
                    problems.append(
                        Problem(
                            "error", "invalid_plugin_manifest", str(manifest), str(exc)
                        )
                    )

    agent_sources = sorted((root / "agents").glob("**/*.md"))
    active_agents = {str(root / agent["source"]) for agent in registry["agents"]}
    inactive_agents = [p for p in agent_sources if str(p) not in active_agents]
    if inactive_agents:
        problems.append(
            Problem(
                "warning",
                "bulk_agent_source",
                "agents",
                f"{len(inactive_agents)} inactive imported agent files remain as source material only",
            )
        )

    skill_sources = sorted((root / "skills").glob("*/SKILL.md"))
    active_skills = {
        str(root / skill["source"] / "SKILL.md") for skill in registry["skills"]
    }
    inactive_skills = [p for p in skill_sources if str(p) not in active_skills]
    if inactive_skills:
        problems.append(
            Problem(
                "warning",
                "inactive_skill_source",
                "skills",
                f"{len(inactive_skills)} inactive top-level skills remain as source material only",
            )
        )

    hook_path = root / "hooks" / "hooks.json"
    if hook_path.is_file():
        try:
            hooks = json.loads(hook_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            problems.append(
                Problem("error", "invalid_hooks_json", str(hook_path), str(exc))
            )
        else:
            if "hooks" not in hooks or not isinstance(hooks["hooks"], dict):
                problems.append(
                    Problem(
                        "error",
                        "invalid_hooks_shape",
                        str(hook_path),
                        "hooks.json needs top-level hooks object",
                    )
                )
            for event, entries in hooks.get("hooks", {}).items():
                if not isinstance(entries, list):
                    problems.append(
                        Problem(
                            "error",
                            "invalid_hooks_event",
                            str(hook_path),
                            f"{event} must be a list",
                        )
                    )
                    continue
                for entry in entries:
                    nested = entry.get("hooks") if isinstance(entry, dict) else None
                    if not isinstance(nested, list):
                        problems.append(
                            Problem(
                                "error",
                                "invalid_hooks_entry",
                                str(hook_path),
                                f"{event} entry needs nested hooks list",
                            )
                        )
                        continue
                    for hook in nested:
                        if (
                            not isinstance(hook, dict)
                            or hook.get("type") != "command"
                            or "command" not in hook
                        ):
                            problems.append(
                                Problem(
                                    "error",
                                    "invalid_hook_command",
                                    str(hook_path),
                                    f"{event} hook needs command type and command",
                                )
                            )

    return problems


def build_targets(
    root: Path, registry: dict[str, Any], output_root: Path, install: bool
) -> list[Path]:
    del install
    _assert_unique([agent["id"] for agent in registry["agents"]], "agent id")
    _assert_unique([skill["id"] for skill in registry["skills"]], "skill id")

    written: list[Path] = []
    for agent in registry["agents"]:
        source = root / agent["source"]
        meta, body = parse_frontmatter(source.read_text(encoding="utf-8"))
        description = agent.get("description") or meta.get("description")
        if not description:
            raise AgentAssetError(f"missing description for {agent['id']}")

        claude_path = output_root / "claude" / "agents" / f"{agent['id']}.md"
        copilot_path = output_root / "copilot" / "agents" / f"{agent['id']}.agent.md"
        codex_path = output_root / "codex" / "agents" / f"{agent['id']}.toml"

        written.append(
            _write(claude_path, _render_claude_agent(agent, description, body))
        )
        written.append(
            _write(copilot_path, _render_copilot_agent(agent, description, body))
        )
        written.append(
            _write(codex_path, _render_codex_agent(agent, description, body))
        )

    for skill in registry["skills"]:
        source = root / skill["source"]
        for target in ("claude", "copilot", "codex"):
            destination = output_root / target / "skills" / skill["id"]
            if destination.exists():
                shutil.rmtree(destination)
            shutil.copytree(source, destination)
            written.append(destination)

    for command in sorted((root / "commands").glob("*.md")):
        written.append(
            _copy_file(command, output_root / "claude" / "commands" / command.name)
        )

    written.append(_write(output_root / "AGENTS.md", _render_agents_md(registry)))
    written.append(
        _write(
            output_root / "CLAUDE.md",
            "Read AGENTS.md first. It is the shared source of truth for this agent workspace.\n",
        )
    )
    written.append(
        _write(
            output_root / "github" / "copilot-instructions.md",
            "Read AGENTS.md first. Use the curated skills and agents generated from registry/active.json.\n",
        )
    )

    # MCP: generate five target fragments from mcp/mcp.json (claude consumed directly)
    mcp_written, _ = build_mcp(root, output_root)
    written.extend(mcp_written)

    return written


def install_targets(root: Path, registry: dict[str, Any], dry_run: bool) -> list[Path]:
    if dry_run:
        return build_targets(
            root, registry, root / "dist" / "agent-assets", install=False
        )

    written = build_targets(
        root, registry, root / "dist" / "agent-assets", install=False
    )
    copy_plan = [
        (
            root / "dist" / "agent-assets" / "claude" / "agents",
            Path.home() / ".claude" / "agents",
        ),
        (
            root / "dist" / "agent-assets" / "claude" / "commands",
            Path.home() / ".claude" / "commands",
        ),
        (
            root / "dist" / "agent-assets" / "claude" / "skills",
            Path.home() / ".claude" / "skills",
        ),
        (
            root / "dist" / "agent-assets" / "copilot" / "agents",
            Path.home() / ".copilot" / "agents",
        ),
        (
            root / "dist" / "agent-assets" / "copilot" / "skills",
            Path.home() / ".copilot" / "skills",
        ),
        (
            root / "dist" / "agent-assets" / "codex" / "agents",
            Path.home() / ".codex" / "agents",
        ),
        (
            root / "dist" / "agent-assets" / "codex" / "skills",
            Path.home() / ".codex" / "skills",
        ),
    ]
    for source, destination in copy_plan:
        destination.mkdir(parents=True, exist_ok=True)
        for item in source.iterdir():
            target = destination / item.name
            if target.exists():
                if target.is_dir():
                    shutil.rmtree(target)
                else:
                    target.unlink()
            if item.is_dir():
                shutil.copytree(item, target)
            else:
                shutil.copy2(item, target)
            written.append(target)

    shutil.copy2(root / "dist" / "agent-assets" / "AGENTS.md", root / "AGENTS.md")
    shutil.copy2(root / "dist" / "agent-assets" / "CLAUDE.md", root / "CLAUDE.md")
    github_dir = root / ".github"
    github_dir.mkdir(exist_ok=True)
    shutil.copy2(
        root / "dist" / "agent-assets" / "github" / "copilot-instructions.md",
        github_dir / "copilot-instructions.md",
    )
    return written


def archive_inactive_sources(root: Path, registry: dict[str, Any]) -> list[Path]:
    archive_root = root / "archive" / "inactive-source-2026-05-12"
    moved: list[Path] = []

    active_agents = {(root / agent["source"]).resolve() for agent in registry["agents"]}
    for path in sorted((root / "agents").glob("**/*.md")):
        if path.resolve() in active_agents:
            continue
        relative = path.relative_to(root / "agents")
        destination = archive_root / "agents" / relative
        moved.append(_move(path, destination))

    active_skill_dirs = {
        (root / skill["source"]).resolve() for skill in registry["skills"]
    }
    for skill_md in sorted((root / "skills").glob("*/SKILL.md")):
        source_dir = skill_md.parent
        if source_dir.resolve() in active_skill_dirs:
            continue
        destination = archive_root / "skills" / source_dir.name
        moved.append(_move(source_dir, destination))

    return moved


def prune_runtime_targets(root: Path, registry: dict[str, Any]) -> list[Path]:
    archive_root = root / "archive" / "runtime-pruned-2026-05-12"
    moved: list[Path] = []

    active_claude_agents = {f"{agent['id']}.md" for agent in registry["agents"]}
    active_copilot_agents = {f"{agent['id']}.agent.md" for agent in registry["agents"]}
    active_codex_agents = {f"{agent['id']}.toml" for agent in registry["agents"]}
    active_skills = {skill["id"] for skill in registry["skills"]}

    runtime_sets = [
        (
            Path.home() / ".claude" / "agents",
            active_claude_agents,
            archive_root / "claude" / "agents",
        ),
        (
            Path.home() / ".copilot" / "agents",
            active_copilot_agents,
            archive_root / "copilot" / "agents",
        ),
        (
            Path.home() / ".codex" / "agents",
            active_codex_agents,
            archive_root / "codex" / "agents",
        ),
    ]
    for directory, active_names, archive in runtime_sets:
        if not directory.exists():
            continue
        for path in sorted(directory.iterdir()):
            if path.name.startswith("."):
                continue
            if path.name not in active_names:
                moved.append(_move(path, archive / path.name))

    skill_sets = [
        (Path.home() / ".claude" / "skills", archive_root / "claude" / "skills"),
        (Path.home() / ".copilot" / "skills", archive_root / "copilot" / "skills"),
        (Path.home() / ".codex" / "skills", archive_root / "codex" / "skills"),
    ]
    for directory, archive in skill_sets:
        if not directory.exists():
            continue
        for path in sorted(directory.iterdir()):
            if path.name.startswith("."):
                continue
            if path.name not in active_skills:
                moved.append(_move(path, archive / path.name))

    return moved


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Validate and sync the shared agent asset registry."
    )
    parser.add_argument(
        "--root", type=Path, default=Path(__file__).resolve().parents[1]
    )
    parser.add_argument("--validate", action="store_true")
    parser.add_argument("--build", action="store_true")
    parser.add_argument("--install", action="store_true")
    parser.add_argument("--archive-inactive", action="store_true")
    parser.add_argument("--prune-runtime", action="store_true")
    args = parser.parse_args()

    root = args.root.resolve()
    registry = load_registry(root / "registry" / "active.json")

    if args.validate:
        problems = validate_workspace(root)
        for problem in problems:
            print(json.dumps(problem.as_dict(), sort_keys=True))
        if any(problem.severity == "error" for problem in problems):
            return 1

    if args.build or args.install:
        written = install_targets(root, registry, dry_run=not args.install)
        for path in written:
            print(path)

    if args.archive_inactive:
        for path in archive_inactive_sources(root, registry):
            print(path)

    if args.prune_runtime:
        for path in prune_runtime_targets(root, registry):
            print(path)

    return 0


def _parse_simple_yaml(raw: str) -> dict[str, Any]:
    result: dict[str, Any] = {}
    current_key: str | None = None
    for line in raw.splitlines():
        if not line.strip():
            continue
        if line.startswith((" ", "\t")) and current_key:
            result[current_key] = f"{result[current_key]}\n{line.strip()}".strip()
            continue
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        current_key = key
        if value.startswith("[") and value.endswith("]"):
            result[key] = [
                part.strip().strip('"').strip("'")
                for part in value[1:-1].split(",")
                if part.strip()
            ]
        elif "," in value and key == "tools":
            result[key] = [part.strip() for part in value.split(",") if part.strip()]
        else:
            result[key] = value.strip('"').strip("'")
    return result


def _render_claude_agent(agent: dict[str, Any], description: str, body: str) -> str:
    return _frontmatter(
        {
            "name": agent["id"],
            "description": description,
            "tools": ", ".join(agent.get("tools", [])),
            "model": "inherit",
        },
        _body(agent, body),
    )


def _render_copilot_agent(agent: dict[str, Any], description: str, body: str) -> str:
    return _frontmatter(
        {
            "name": agent.get("display_name", _title(agent["id"])),
            "description": description,
            "tools": agent.get("tools", []),
        },
        _body(agent, body),
    )


def _render_codex_agent(agent: dict[str, Any], description: str, body: str) -> str:
    fields = {
        "name": agent["id"].replace("-", "_"),
        "description": description,
        "model_reasoning_effort": agent.get("codex_reasoning_effort", "medium"),
        "sandbox_mode": agent.get("codex_sandbox_mode", "workspace-write"),
    }
    lines = [f'{key} = "{_toml_escape(value)}"' for key, value in fields.items()]
    lines.append('developer_instructions = """')
    lines.append(_toml_multiline(_body(agent, body)))
    lines.append('"""')
    return "\n".join(lines) + "\n"


def _render_agents_md(registry: dict[str, Any]) -> str:
    agents = "\n".join(
        f"- `{agent['id']}`: {agent['description']}" for agent in registry["agents"]
    )
    skills = "\n".join(
        f"- `{skill['id']}`: {skill['source']}" for skill in registry["skills"]
    )
    plugins = "\n".join(
        f"- `{plugin['id']}`: {plugin['source']}" for plugin in registry["plugins"]
    )
    return f"""# Shared Agent Workspace

This folder is the single source of truth for local Claude, Codex, and Copilot agent assets.

## Operating Rules

- Treat `registry/active.json` as the active surface. Files outside that registry are vendor imports or archived source material.
- Validate with `python3 scripts/agent_assets.py --validate`.
- Build generated adapters with `python3 scripts/agent_assets.py --build`.
- Install generated adapters with `python3 scripts/agent_assets.py --install`.
- Archive inactive imported source files with `python3 scripts/agent_assets.py --archive-inactive`.
- Prune non-curated runtime files with `python3 scripts/agent_assets.py --prune-runtime`.
- Prefer narrow active agents over hundreds of overlapping personas.

## Active Agents

{agents}

## Active Skills

{skills}

## Active Plugins

{plugins}
"""


def _body(agent: dict[str, Any], body: str) -> str:
    return (
        f"# {agent.get('display_name', _title(agent['id']))}\n\n"
        "These instructions were generated from `/Users/jerry/.agents/registry/active.json`.\n\n"
        f"{body.strip()}\n"
    )


def _frontmatter(meta: dict[str, Any], body: str) -> str:
    lines = ["---"]
    for key, value in meta.items():
        if isinstance(value, list):
            rendered = ", ".join(f'"{item}"' for item in value)
            lines.append(f"{key}: [{rendered}]")
        else:
            lines.append(f"{key}: {value}")
    lines.extend(["---", "", body.rstrip(), ""])
    return "\n".join(lines)


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _copy_file(source: Path, destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)
    return destination


def _move(source: Path, destination: Path) -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        destination = _unique_destination(destination)
    shutil.move(str(source), str(destination))
    return destination


def _unique_destination(path: Path) -> Path:
    stem = path.stem
    suffix = path.suffix
    parent = path.parent
    for index in range(1, 1000):
        candidate = parent / f"{stem}.{index}{suffix}"
        if not candidate.exists():
            return candidate
    raise AgentAssetError(f"could not create unique archive path for {path}")


def _assert_unique(values: list[str], label: str) -> None:
    seen: set[str] = set()
    duplicates = sorted({value for value in values if value in seen or seen.add(value)})
    if duplicates:
        raise AgentAssetError(f"duplicate {label}: {', '.join(duplicates)}")


def _title(value: str) -> str:
    return " ".join(part.capitalize() for part in value.split("-"))


def _toml_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


def _toml_multiline(value: str) -> str:
    return value.replace('"""', '\\"\\"\\"')


# ---------------------------------------------------------------------------
# MCP support — Phase 1: parse canonical source + emit five target fragments
# ---------------------------------------------------------------------------

_KNOWN_TRANSPORTS = frozenset({"stdio", "http", "sse", "ws"})
_KNOWN_TARGETS = frozenset({"claude", "codex", "copilot", "opencode", "pi", "vscode"})


def load_mcp_source(root: Path) -> dict[str, Any]:
    """Read mcp/mcp.json (Claude-native format) and return the raw object."""
    path = root / "mcp" / "mcp.json"
    if not path.is_file():
        return {}
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def _parse_native_mcp(obj: dict[str, Any], source_agent: str) -> list[dict[str, Any]]:
    """Parse a native MCP config object into the canonical IR list (§2a).

    Supported source_agent values: "claude", "codex", "copilot", "opencode", "pi", "vscode".
    Transport is re-derived: command present => stdio; url/remote present => http.
    Agent-internal provenance keys (pi _piClaudeMarketplace/directTools, copilot source/sourcePath)
    are stripped and do NOT appear in the IR.
    """
    servers: list[dict[str, Any]] = []

    if source_agent == "claude":
        # Native shape: {"mcpServers": {"<id>": {command, args, env?, description?, ...}}}
        for srv_id, entry in obj.get("mcpServers", {}).items():
            command = entry.get("command")
            url = entry.get("url") or (entry.get("remote") or {}).get("url")
            transport = "stdio" if command else "http"
            # Fail-loud guard — spec matrix.md §5 de-risk #1
            if transport not in _KNOWN_TRANSPORTS:
                raise AgentAssetError(
                    f"_parse_native_mcp: server '{srv_id}' has unknown transport"
                    f" '{transport}'; expected one of {sorted(_KNOWN_TRANSPORTS)}"
                )
            raw_exclude: list[str] = list(
                (entry.get("targets") or {}).get("exclude", [])
            )
            for t in raw_exclude:
                if t not in _KNOWN_TARGETS:
                    raise AgentAssetError(
                        f"_parse_native_mcp: server '{srv_id}' targets.exclude"
                        f" contains unknown target '{t}';"
                        f" expected one of {sorted(_KNOWN_TARGETS)}"
                    )
            remote = None
            if url:
                remote = {
                    "url": url,
                    "headers": entry.get("headers", {}),
                    "bearerTokenEnvVar": None,
                    "oauth": entry.get("oauth"),
                }
            ir: dict[str, Any] = {
                "id": srv_id,
                "description": entry.get("description", ""),
                "transport": transport,
                "command": command,
                "args": list(entry.get("args", [])),
                "env": dict(entry.get("env", {})),
                "remote": remote,
                "timeoutSec": None,
                "toolAllow": ["*"],
                "toolApproval": {},
                "required": entry.get("required", True),
                "enabled": entry.get("enabled", True),
                "targets": {"exclude": raw_exclude},
            }
            servers.append(ir)

    elif source_agent == "codex":
        # Native shape: TOML parsed to dict; mcp_servers key holds per-server dicts.
        # The dict already has command/args/env/url/transport keys.
        for srv_id, entry in obj.get("mcp_servers", {}).items():
            if isinstance(entry, dict) and "approval_mode" in entry:
                # This is a tool subtable, not a server — skip.
                continue
            # entry may contain nested tool dicts; filter those out.
            entry = {k: v for k, v in entry.items() if not isinstance(v, dict)}
            url = entry.get("url")
            command = entry.get("command")
            transport = "http" if url else "stdio"
            remote = None
            if url:
                remote = {
                    "url": url,
                    "headers": {},
                    "bearerTokenEnvVar": entry.get("bearer_token_env_var"),
                    "oauth": None,
                }
            timeout_sec = entry.get("startup_timeout_sec") or entry.get(
                "tool_timeout_sec"
            )
            ir = {
                "id": srv_id,
                "description": "",
                "transport": transport,
                "command": command,
                "args": list(entry.get("args", [])),
                "env": dict(entry.get("env", {})),
                "remote": remote,
                "timeoutSec": timeout_sec,
                "toolAllow": ["*"],
                "toolApproval": {},
                "required": entry.get("required", True),
                "enabled": entry.get("enabled", True),
                "targets": {"exclude": []},
            }
            servers.append(ir)

    elif source_agent == "pi":
        # Native shape: {"mcpServers": {"<id>": {command, args, env?}}}
        for srv_id, entry in obj.get("mcpServers", {}).items():
            ir = {
                "id": srv_id,
                "description": "",
                "transport": "stdio",
                "command": entry.get("command"),
                "args": list(entry.get("args", [])),
                "env": dict(entry.get("env", {})),
                "remote": None,
                "timeoutSec": None,
                "toolAllow": ["*"],
                "toolApproval": {},
                "required": True,
                "enabled": True,
                "targets": {"exclude": []},
            }
            servers.append(ir)

    elif source_agent == "copilot":
        # Native shape: {"mcpServers": {"<id>": {type:"local", command, args, env?, tools?, source?, sourcePath?}}}
        # Strip agent-internal provenance keys: source, sourcePath.
        for srv_id, entry in obj.get("mcpServers", {}).items():
            command = entry.get("command")
            url = entry.get("url")
            transport = "stdio" if command else "http"
            remote = None
            if url:
                remote = {
                    "url": url,
                    "headers": entry.get("headers") or {},
                    "bearerTokenEnvVar": None,
                    "oauth": None,
                }
            tools = entry.get("tools") or ["*"]
            ir = {
                "id": srv_id,
                "description": entry.get("description", ""),
                "transport": transport,
                "command": command,
                "args": list(entry.get("args") or []),
                "env": dict(entry.get("env") or {}),
                "remote": remote,
                "timeoutSec": None,
                "toolAllow": tools,
                "toolApproval": {},
                "required": entry.get("required", True),
                "enabled": entry.get("enabled", True),
                "targets": {"exclude": []},
            }
            servers.append(ir)

    elif source_agent == "opencode":
        # Native shape: {"mcp": {"<id>": {type:"local"|"remote", command:[argv...], environment?, enabled?}}}
        # command is a merged argv array: command[0] is the binary, rest are args.
        # environment -> env.  type:"local" -> stdio; type:"remote" -> http.
        for srv_id, entry in obj.get("mcp", {}).items():
            oc_type = entry.get("type", "local")
            argv = entry.get("command") or []
            if isinstance(argv, str):
                argv = [argv]
            command = argv[0] if argv else None
            args = list(argv[1:]) if len(argv) > 1 else []
            url = entry.get("url")
            transport = "http" if (oc_type == "remote" or url) else "stdio"
            remote = None
            if url:
                headers = entry.get("headers") or {}
                bearer = entry.get("bearerTokenEnvVar")
                remote = {
                    "url": url,
                    "headers": headers,
                    "bearerTokenEnvVar": bearer,
                    "oauth": None,
                }
            env = dict(entry.get("environment") or entry.get("env") or {})
            ir = {
                "id": srv_id,
                "description": entry.get("description", ""),
                "transport": transport,
                "command": command,
                "args": args,
                "env": env,
                "remote": remote,
                "timeoutSec": None,
                "toolAllow": ["*"],
                "toolApproval": {},
                "required": entry.get("required", True),
                "enabled": entry.get("enabled", True),
                "targets": {"exclude": []},
            }
            servers.append(ir)

    elif source_agent == "vscode":
        # Native shape: {"servers": {"<id>": {type:"stdio"|"http", command, args, env?, url?, headers?}}}
        # type:"stdio" -> stdio; type:"http" -> remote.
        for srv_id, entry in obj.get("servers", {}).items():
            vs_type = entry.get("type", "stdio")
            command = entry.get("command")
            url = entry.get("url")
            transport = "http" if (vs_type == "http" or url) else "stdio"
            remote = None
            if url:
                headers = entry.get("headers") or {}
                bearer_raw = entry.get("authorization", "")
                bearer = None
                if bearer_raw.startswith("Bearer "):
                    # Best-effort: extract env-var name from ${VAR}
                    token_part = bearer_raw[len("Bearer ") :]
                    if token_part.startswith("${") and token_part.endswith("}"):
                        bearer = token_part[2:-1]
                remote = {
                    "url": url,
                    "headers": headers,
                    "bearerTokenEnvVar": bearer,
                    "oauth": None,
                }
            env = dict(entry.get("env") or {})
            ir = {
                "id": srv_id,
                "description": entry.get("description", ""),
                "transport": transport,
                "command": command,
                "args": list(entry.get("args") or []),
                "env": env,
                "remote": remote,
                "timeoutSec": None,
                "toolAllow": ["*"],
                "toolApproval": {},
                "required": entry.get("required", True),
                "enabled": entry.get("enabled", True),
                "targets": {"exclude": []},
            }
            servers.append(ir)

    else:
        raise AgentAssetError(
            f"_parse_native_mcp: unsupported source_agent '{source_agent}'"
        )

    return servers


def _render_secret_ref(env_var: str, target: str) -> str:
    """Render a secret env-var reference in the per-target interpolation syntax."""
    if target in ("claude", "copilot", "vscode"):
        return f"${{{env_var}}}"
    if target == "opencode":
        return f"{{env:{env_var}}}"
    # codex / pi: pass env-var name as the value; the runtime resolves it.
    return env_var


def _render_codex_mcp_toml(servers: list[dict[str, Any]]) -> tuple[str, list[Problem]]:
    """Emit Codex TOML fragment: [mcp_servers.<id>] tables. Returns (toml_text, problems)."""
    lines: list[str] = []
    problems: list[Problem] = []
    for srv in servers:
        if "codex" in (srv.get("targets") or {}).get("exclude", []):
            continue
        sid = srv["id"]
        transport = srv.get("transport", "stdio")
        remote = srv.get("remote") or {}

        lines.append(f"[mcp_servers.{sid}]")

        if transport == "stdio":
            # command and args
            cmd = srv.get("command") or ""
            lines.append(f'command = "{_toml_escape(cmd)}"')
            args = srv.get("args") or []
            if args:
                lines.append("args = [")
                for arg in args:
                    lines.append(f'    "{_toml_escape(arg)}",')
                lines.append("]")
            env = srv.get("env") or {}
            if env:
                for k, v in env.items():
                    lines.append(f'env.{k} = "{_toml_escape(str(v))}"')
        else:
            # remote: url + transport + optional bearer_token_env_var; NO type key
            url = remote.get("url", "")
            lines.append(f'url = "{_toml_escape(url)}"')
            lines.append('transport = "streamable_http"')
            bearer = remote.get("bearerTokenEnvVar")
            if bearer:
                lines.append(f'bearer_token_env_var = "{_toml_escape(bearer)}"')
            headers = remote.get("headers") or {}
            if headers:
                lines.append(f"[mcp_servers.{sid}.http_headers]")
                for hk, hv in headers.items():
                    lines.append(f'{hk} = "{_toml_escape(str(hv))}"')

        # Dropped fields — record in manifest
        if srv.get("toolAllow") and srv["toolAllow"] != ["*"]:
            problems.append(
                Problem(
                    "info",
                    "dropped_tool_allow",
                    sid,
                    "toolAllow is not supported by codex; dropped",
                )
            )
        if (srv.get("remote") or {}).get("oauth"):
            problems.append(
                Problem(
                    "info",
                    "dropped_oauth",
                    sid,
                    "oauth is not supported by codex; dropped",
                )
            )

        lines.append("")  # blank line between tables

    return "\n".join(lines), problems


def _render_copilot_mcp(
    servers: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[Problem]]:
    """Emit Copilot JSON fragment: {mcpServers: {<id>: {type, command, args, env, tools}}}."""
    result: dict[str, Any] = {}
    problems: list[Problem] = []
    for srv in servers:
        if "copilot" in (srv.get("targets") or {}).get("exclude", []):
            continue
        sid = srv["id"]
        transport = srv.get("transport", "stdio")
        remote = srv.get("remote") or {}

        if transport == "stdio":
            entry: dict[str, Any] = {
                "type": "local",
                "command": srv.get("command"),
                "args": list(srv.get("args") or []),
                "tools": list(srv.get("toolAllow") or ["*"]),
            }
            env = srv.get("env") or {}
            if env:
                entry["env"] = env
        else:
            entry = {
                "type": "http",
                "url": remote.get("url", ""),
                "tools": list(srv.get("toolAllow") or ["*"]),
            }
            headers = remote.get("headers") or {}
            if headers:
                entry["headers"] = headers
            bearer = remote.get("bearerTokenEnvVar")
            if bearer:
                entry["authorization"] = (
                    f"Bearer {_render_secret_ref(bearer, 'copilot')}"
                )
            if remote.get("oauth"):
                problems.append(
                    Problem(
                        "info",
                        "dropped_oauth",
                        sid,
                        "oauth is not supported by copilot; dropped",
                    )
                )

        result[sid] = entry

    return {"mcpServers": result}, problems


def _render_opencode_mcp(
    servers: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[Problem]]:
    """Emit OpenCode JSON fragment: {mcp: {<id>: {type, command[], environment?, enabled}}}."""
    result: dict[str, Any] = {}
    problems: list[Problem] = []
    for srv in servers:
        if "opencode" in (srv.get("targets") or {}).get("exclude", []):
            continue
        sid = srv["id"]
        transport = srv.get("transport", "stdio")
        remote = srv.get("remote") or {}

        if transport == "stdio":
            # Merge [command] + args into one argv array; rename env -> environment
            cmd = srv.get("command") or ""
            argv = [cmd] + list(srv.get("args") or [])
            entry: dict[str, Any] = {
                "type": "local",
                "command": argv,
                "enabled": True,
            }
            env = srv.get("env") or {}
            if env:
                entry["environment"] = env
            # toolAllow dropped — record
            if srv.get("toolAllow") and srv["toolAllow"] != ["*"]:
                problems.append(
                    Problem(
                        "info",
                        "dropped_tool_allow",
                        sid,
                        "toolAllow is not supported by opencode; dropped",
                    )
                )
            problems.append(
                Problem(
                    "info",
                    "transformed_env_key",
                    sid,
                    "env renamed to environment for opencode; merged command+args into argv array",
                )
            )
        else:
            entry = {
                "type": "remote",
                "url": remote.get("url", ""),
                "enabled": True,
            }
            headers = remote.get("headers") or {}
            if headers:
                entry["headers"] = headers
            bearer = remote.get("bearerTokenEnvVar")
            if bearer:
                entry["authorization"] = (
                    f"Bearer {_render_secret_ref(bearer, 'opencode')}"
                )
            if remote.get("oauth"):
                problems.append(
                    Problem(
                        "info",
                        "dropped_oauth",
                        sid,
                        "oauth is not supported by opencode; dropped",
                    )
                )

        result[sid] = entry

    return {"mcp": result}, problems


def _render_pi_mcp(
    servers: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[Problem]]:
    """Emit Pi JSON fragment: {mcpServers: {<id>: {command, args, env?}}}. Remote servers dropped."""
    result: dict[str, Any] = {}
    problems: list[Problem] = []
    for srv in servers:
        if "pi" in (srv.get("targets") or {}).get("exclude", []):
            continue
        sid = srv["id"]
        transport = srv.get("transport", "stdio")

        if transport != "stdio":
            problems.append(
                Problem(
                    "info",
                    "dropped_remote_server",
                    sid,
                    "pi adapter is stdio-only; remote server dropped",
                )
            )
            continue

        entry: dict[str, Any] = {
            "command": srv.get("command"),
            "args": list(srv.get("args") or []),
        }
        env = srv.get("env") or {}
        if env:
            entry["env"] = env

        if srv.get("toolAllow") and srv["toolAllow"] != ["*"]:
            problems.append(
                Problem(
                    "info",
                    "dropped_tool_allow",
                    sid,
                    "toolAllow is not supported by pi; dropped",
                )
            )

        result[sid] = entry

    return {"mcpServers": result}, problems


def _render_vscode_mcp(
    servers: list[dict[str, Any]],
) -> tuple[dict[str, Any], list[Problem]]:
    """Emit VS Code JSON fragment: {servers: {<id>: {type, command, args, env?}}}."""
    result: dict[str, Any] = {}
    problems: list[Problem] = []
    for srv in servers:
        if "vscode" in (srv.get("targets") or {}).get("exclude", []):
            continue
        sid = srv["id"]
        transport = srv.get("transport", "stdio")
        remote = srv.get("remote") or {}

        if transport == "stdio":
            entry: dict[str, Any] = {
                "type": "stdio",
                "command": srv.get("command"),
                "args": list(srv.get("args") or []),
            }
            env = srv.get("env") or {}
            if env:
                entry["env"] = env
        else:
            # SSE is deprecated; coerce to http
            entry = {
                "type": "http",
                "url": remote.get("url", ""),
            }
            headers = remote.get("headers") or {}
            if headers:
                entry["headers"] = headers
            bearer = remote.get("bearerTokenEnvVar")
            if bearer:
                entry["authorization"] = (
                    f"Bearer {_render_secret_ref(bearer, 'vscode')}"
                )
            if transport == "sse":
                problems.append(
                    Problem(
                        "info",
                        "coerced_sse_to_http",
                        sid,
                        "SSE transport coerced to http for vscode (SSE deprecated)",
                    )
                )
            if remote.get("oauth"):
                problems.append(
                    Problem(
                        "info",
                        "dropped_oauth",
                        sid,
                        "oauth is not supported by vscode; dropped",
                    )
                )

        if srv.get("toolAllow") and srv["toolAllow"] != ["*"]:
            problems.append(
                Problem(
                    "info",
                    "dropped_tool_allow",
                    sid,
                    "toolAllow is not supported by vscode; dropped",
                )
            )

        result[sid] = entry

    return {"servers": result, "inputs": []}, problems


def _write_json(path: Path, obj: Any) -> Path:
    """Write a JSON object to path, creating parent directories as needed."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return path


def build_mcp(root: Path, output_root: Path) -> tuple[list[Path], dict[str, Any]]:
    """Load mcp/mcp.json, render five target fragments, write to dist/, return manifest."""
    raw = load_mcp_source(root)
    servers = _parse_native_mcp(raw, "claude")

    all_problems: dict[str, list[dict[str, str]]] = {}
    written: list[Path] = []

    # Codex → TOML fragment
    toml_text, problems = _render_codex_mcp_toml(servers)
    written.append(
        _write(output_root / "codex" / "mcp" / "config.fragment.toml", toml_text)
    )
    all_problems["codex"] = [p.as_dict() for p in problems]

    # Copilot → JSON
    copilot_obj, problems = _render_copilot_mcp(servers)
    written.append(
        _write_json(output_root / "copilot" / "mcp" / "mcp-config.json", copilot_obj)
    )
    all_problems["copilot"] = [p.as_dict() for p in problems]

    # OpenCode → JSON
    opencode_obj, problems = _render_opencode_mcp(servers)
    written.append(
        _write_json(
            output_root / "opencode" / "mcp" / "opencode.fragment.json", opencode_obj
        )
    )
    all_problems["opencode"] = [p.as_dict() for p in problems]

    # Pi → JSON
    pi_obj, problems = _render_pi_mcp(servers)
    written.append(_write_json(output_root / "pi" / "mcp" / "mcp.json", pi_obj))
    all_problems["pi"] = [p.as_dict() for p in problems]

    # VS Code → JSON
    vscode_obj, problems = _render_vscode_mcp(servers)
    written.append(_write_json(output_root / "vscode" / "mcp" / "mcp.json", vscode_obj))
    all_problems["vscode"] = [p.as_dict() for p in problems]

    manifest = {"generated_from": "mcp/mcp.json", "targets": all_problems}
    manifest_path = output_root / "PORT_MANIFEST.json"
    _write_json(manifest_path, manifest)
    written.append(manifest_path)

    return written, manifest


# ---------------------------------------------------------------------------
# MCP merge-install: per-target table + merge engine (never clobbers user servers)
# ---------------------------------------------------------------------------

# Each entry: (dist fragment relative path, live target path, merge strategy)
#   merge strategy = "<format>:<top-level key>"
#   formats: json, jsonc, toml
MCP_INSTALL: list[tuple[str, Path, str]] = [
    (
        "claude/mcp/mcp.json",
        Path.home() / ".claude" / "mcp" / "mcp.json",
        "json:mcpServers",
    ),
    (
        "codex/mcp/config.fragment.toml",
        Path.home() / ".codex" / "config.toml",
        "toml:mcp_servers",
    ),
    (
        "copilot/mcp/mcp-config.json",
        Path.home() / ".copilot" / "mcp-config.json",
        "json:mcpServers",
    ),
    (
        "opencode/mcp/opencode.fragment.json",
        Path.home() / ".config" / "opencode" / "opencode.jsonc",
        "jsonc:mcp",
    ),
    (
        "pi/mcp/mcp.json",
        Path.home() / ".pi" / "agent" / "mcp.json",
        "json:mcpServers",
    ),
    (
        "vscode/mcp/mcp.json",
        Path.home() / "Library" / "Application Support" / "Code" / "User" / "mcp.json",
        "json:servers",
    ),
]


def _backup_path(live: Path) -> Path:
    """Return a timestamped backup path for a live file (same scheme as setup.py)."""
    import datetime

    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return live.parent / f"{live.name}.backup-{ts}"


def _strip_jsonc_comments(text: str) -> str:
    """Strip // and /* */ comments from JSONC text, preserving line structure."""
    import re

    # Remove /* ... */ block comments (non-greedy, dotall)
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
    # Remove // line comments — but not inside strings (best-effort: skip lines in strings)
    lines = []
    for line in text.split("\n"):
        # Only strip if // appears outside a string literal (heuristic: odd number of " before it)
        idx = line.find("//")
        if idx == -1:
            lines.append(line)
            continue
        before = line[:idx]
        if before.count('"') % 2 == 0:
            lines.append(before.rstrip())
        else:
            lines.append(line)
    return "\n".join(lines)


def _merge_json_mcp(
    live_path: Path,
    fragment_servers: dict[str, Any],
    top_key: str,
    dry_run: bool,
    add_only: bool = False,
) -> dict[str, Any]:
    """Merge canonical servers into a JSON/JSONC live file under top_key.

    Returns a diff dict: {added: [...], updated: [...], preserved: [...], backup: str|None}.
    When dry_run=False, writes the merged file (backup first).
    When add_only=True, existing server entries are never overwritten (preserved as-is).
    """
    existing_obj: dict[str, Any] = {}
    if live_path.is_file():
        raw = live_path.read_text(encoding="utf-8")
        clean = _strip_jsonc_comments(raw) if live_path.suffix == ".jsonc" else raw
        try:
            existing_obj = json.loads(clean)
        except json.JSONDecodeError:
            existing_obj = {}

    existing_servers: dict[str, Any] = dict(existing_obj.get(top_key) or {})
    canonical_ids = set(fragment_servers.keys())
    user_ids = set(existing_servers.keys()) - canonical_ids

    added = [sid for sid in fragment_servers if sid not in existing_servers]
    updated = [sid for sid in fragment_servers if sid in existing_servers]
    preserved = list(user_ids)

    if not dry_run:
        backup = _backup_path(live_path)
        merged_servers = dict(existing_servers)
        if add_only:
            # Only insert servers that are not already present; preserve existing entries.
            for sid, entry in fragment_servers.items():
                if sid not in merged_servers:
                    merged_servers[sid] = entry
        else:
            merged_servers.update(fragment_servers)
        merged_obj = dict(existing_obj)
        merged_obj[top_key] = merged_servers
        if not live_path.parent.exists():
            live_path.parent.mkdir(parents=True, exist_ok=True)
        if live_path.is_file():
            live_path.rename(backup)
        live_path.write_text(
            json.dumps(merged_obj, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        backup_str = str(backup)
    else:
        backup_str = str(_backup_path(live_path)) + " (dry-run, not created)"

    return {
        "added": added,
        "updated": updated,
        "preserved": preserved,
        "backup": backup_str,
    }


def _merge_toml_mcp(
    live_path: Path,
    toml_fragment: str,
    dry_run: bool,
    add_only: bool = False,
) -> dict[str, Any]:
    """Merge [mcp_servers.*] tables from toml_fragment into live config.toml.

    Preserves all non-mcp_servers content byte-stable. Only upserts server tables
    whose id appears in the fragment; user-authored mcp_servers tables are preserved.
    When add_only=True, existing server tables are never replaced.
    Returns diff dict.
    """
    import re

    existing_text = ""
    if live_path.is_file():
        existing_text = live_path.read_text(encoding="utf-8")

    # Extract canonical server IDs from the fragment
    fragment_ids: list[str] = re.findall(
        r"^\[mcp_servers\.([^\].]+)\]", toml_fragment, re.MULTILINE
    )
    # Deduplicate (subtables like mcp_servers.foo.http_headers should not add extra ids)
    seen: set[str] = set()
    canonical_ids: list[str] = []
    for sid in fragment_ids:
        if "." not in sid and sid not in seen:
            canonical_ids.append(sid)
            seen.add(sid)

    # Extract existing server IDs from live file
    existing_ids: list[str] = re.findall(
        r"^\[mcp_servers\.([^.\]]+)\]", existing_text, re.MULTILINE
    )
    existing_id_set = set(existing_ids)
    canonical_id_set = set(canonical_ids)

    added = [sid for sid in canonical_ids if sid not in existing_id_set]
    updated = [sid for sid in canonical_ids if sid in existing_id_set]
    preserved = list(existing_id_set - canonical_id_set)

    if not dry_run:
        backup = _backup_path(live_path)
        if add_only:
            # Only append tables for servers not already present; never remove existing blocks.
            ids_to_add = set(added)  # servers missing from live file

            # Extract only the blocks for ids_to_add from the fragment
            fragment_lines_to_add: list[str] = []
            in_block = False
            for line in toml_fragment.split("\n"):
                if line.startswith("["):
                    m = re.match(r"^\[mcp_servers\.([^.\]]+)", line)
                    if m:
                        block_id = m.group(1)
                        in_block = block_id in ids_to_add
                    else:
                        in_block = False
                if in_block:
                    fragment_lines_to_add.append(line)

            pruned = existing_text.rstrip("\n")
            if fragment_lines_to_add:
                merged_text = (
                    pruned + "\n\n" + "\n".join(fragment_lines_to_add).strip() + "\n"
                )
            else:
                merged_text = pruned + "\n"
        else:
            # Remove all existing [mcp_servers.<canonical_id>*] blocks from the live text,
            # then append the full fragment (upsert/overwrite mode).
            result_lines: list[str] = []
            skip = False
            for line in existing_text.split("\n"):
                # Any table header resets skip; then we re-check if it's a canonical mcp block.
                if line.startswith("["):
                    m = re.match(r"^\[mcp_servers\.([^.\]]+)", line)
                    if m:
                        block_id = m.group(1)
                        skip = block_id in canonical_id_set
                    else:
                        skip = False
                if not skip:
                    result_lines.append(line)
            # Append the fragment (which contains all canonical server tables)
            pruned = "\n".join(result_lines).rstrip("\n")
            merged_text = pruned + "\n\n" + toml_fragment.strip() + "\n"
        if not live_path.parent.exists():
            live_path.parent.mkdir(parents=True, exist_ok=True)
        if live_path.is_file():
            live_path.rename(backup)
        live_path.write_text(merged_text, encoding="utf-8")
        backup_str = str(backup)
    else:
        backup_str = str(_backup_path(live_path)) + " (dry-run, not created)"

    return {
        "added": added,
        "updated": updated,
        "preserved": preserved,
        "backup": backup_str,
    }


def _merge_mcp_install(
    dist_root: Path,
    dry_run: bool = True,
    managed_ids: set[str] | None = None,
    add_only: bool = True,
) -> list[dict[str, Any]]:
    """Merge dist MCP fragments into live agent homes.

    For each entry in MCP_INSTALL:
    - Reads the rendered fragment from dist_root / <fragment path>
    - Filters to only servers whose id is in managed_ids (if provided)
    - Merges ONLY the managed server ids under the live file's top-level key
    - Preserves all user-authored servers + sibling keys
    - When add_only=True (default): existing server entries are never overwritten
    - When dry_run=False: backs up the live file first, then writes merged result
    - When dry_run=True: computes and returns the diff without writing anything

    Returns list of per-target diffs:
    [{target, live_path, added, updated, preserved, backup, skipped_reason?}, ...]
    """
    results: list[dict[str, Any]] = []

    for frag_rel, live_path, strategy in MCP_INSTALL:
        fmt, top_key = strategy.split(":", 1)
        frag_path = dist_root / frag_rel

        target_name = frag_rel.split("/")[0]

        if not frag_path.is_file():
            results.append(
                {
                    "target": target_name,
                    "live_path": str(live_path),
                    "skipped_reason": f"fragment not found: {frag_path}",
                }
            )
            continue

        try:
            if fmt in ("json", "jsonc"):
                fragment_obj = json.loads(frag_path.read_text(encoding="utf-8"))
                # The fragment has a top-level key matching the live file's key
                # (e.g. mcpServers or mcp or servers)
                fragment_servers: dict[str, Any] = fragment_obj.get(top_key) or {}
                # Filter to managed ids only
                if managed_ids is not None:
                    fragment_servers = {
                        k: v for k, v in fragment_servers.items() if k in managed_ids
                    }
                diff = _merge_json_mcp(
                    live_path, fragment_servers, top_key, dry_run, add_only=add_only
                )
            elif fmt == "toml":
                toml_fragment = frag_path.read_text(encoding="utf-8")
                # Filter TOML fragment to managed ids only by rebuilding from parsed blocks
                if managed_ids is not None:
                    import re as _re

                    filtered_lines: list[str] = []
                    in_managed = False
                    for line in toml_fragment.split("\n"):
                        if line.startswith("["):
                            m = _re.match(r"^\[mcp_servers\.([^.\]]+)", line)
                            if m:
                                in_managed = m.group(1) in managed_ids
                            else:
                                in_managed = False
                        if in_managed:
                            filtered_lines.append(line)
                    toml_fragment = "\n".join(filtered_lines)
                diff = _merge_toml_mcp(
                    live_path, toml_fragment, dry_run, add_only=add_only
                )
            else:
                results.append(
                    {
                        "target": target_name,
                        "live_path": str(live_path),
                        "skipped_reason": f"unknown merge format: {fmt}",
                    }
                )
                continue

            results.append(
                {
                    "target": target_name,
                    "live_path": str(live_path),
                    **diff,
                }
            )

        except Exception as exc:  # noqa: BLE001
            results.append(
                {
                    "target": target_name,
                    "live_path": str(live_path),
                    "skipped_reason": f"error: {exc}",
                }
            )

    return results


if __name__ == "__main__":
    raise SystemExit(main())
