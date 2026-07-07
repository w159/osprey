"""Structure guarantees for the agents/ source directory after consolidation.
These guard the invariants the consolidation established so they don't silently
regress (e.g. generated .toml creeping back in, or orchestrate's companions
being deleted)."""
from __future__ import annotations

import re

ORCHESTRATE_COMPANIONS = [
    "orc-explorer",
    "orc-implementer",
    "orc-verifier",
    "orc-db-prober",
    "orc-ui-runtime-tester",
]


def test_no_generated_toml_in_source(root):
    tomls = sorted(p.name for p in (root / "agents").glob("*.toml"))
    assert not tomls, f"generated .toml belongs in dist/, not agents/: {tomls}"


def test_no_nested_subdirs_in_agents(root):
    subdirs = sorted(p.name for p in (root / "agents").iterdir() if p.is_dir())
    assert not subdirs, f"agents/ should be flat after consolidation; found: {subdirs}"


def test_orchestrate_companions_present(root):
    # The orchestrate skill dispatches these by name; deleting one breaks routing.
    missing = [n for n in ORCHESTRATE_COMPANIONS if not (root / "agents" / f"{n}.md").is_file()]
    assert not missing, f"orchestrate companion agents missing: {missing}"


def test_no_duplicate_agent_basenames(root):
    names = [p.name for p in (root / "agents").glob("*.md")]
    dupes = sorted({n for n in names if names.count(n) > 1})
    assert not dupes, f"duplicate agent files: {dupes}"


def test_every_agent_md_has_frontmatter(root, aa):
    for p in sorted((root / "agents").glob("*.md")):
        meta, body = aa.parse_frontmatter(p.read_text(encoding="utf-8"))
        assert meta.get("name"), f"{p.name}: missing frontmatter 'name'"
        assert meta.get("description"), f"{p.name}: missing frontmatter 'description'"
        assert body.strip(), f"{p.name}: empty body"


def test_all_registry_agent_names_match_id(root, registry, aa):
    """~/.codex/agents and ~/.pi/agent/agents symlink straight into agents/, so
    sources are loaded directly and identity comes from the `name` field. It must
    equal the id and be lowercase-hyphen (per Claude Code docs) or the agent loads
    under the wrong identity / is rejected. This is the core symlink invariant."""
    for a in registry["agents"]:
        meta, _ = aa.parse_frontmatter((root / a["source"]).read_text(encoding="utf-8"))
        assert meta.get("name") == a["id"], f"{a['id']}: source name '{meta.get('name')}' != id"
        assert re.fullmatch(r"[a-z0-9-]+", meta["name"]), f"{a['id']}: name must be lowercase-hyphen"


def test_curated_agents_declare_tools_and_model(root, registry, aa):
    """Curated (non-orc) agents pin tools + model explicitly — this guards the
    exact regression where rich personas with no tools/model got promoted. The
    orc-* companions are exempt: they intentionally inherit all tools (MCP browser
    tools, etc.) and set model per the orchestrate tier table."""
    for a in registry["agents"]:
        if a["id"].startswith("orc-"):
            continue
        meta, _ = aa.parse_frontmatter((root / a["source"]).read_text(encoding="utf-8"))
        assert meta.get("tools"), f"{a['id']}: curated agent missing 'tools'"
        assert meta.get("model"), f"{a['id']}: curated agent missing 'model'"
