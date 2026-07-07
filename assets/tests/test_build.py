"""Build pipeline: registry -> per-tool adapters. Builds into a temp dir so the
real dist/ is untouched, then asserts each active agent/skill is emitted in the
correct shape for Claude, Codex, and Copilot."""
from __future__ import annotations


def test_build_emits_all_adapters(root, registry, aa, tmp_path):
    aa.build_targets(root, registry, tmp_path, install=False)
    for a in registry["agents"]:
        i = a["id"]
        assert (tmp_path / "claude" / "agents" / f"{i}.md").is_file(), f"missing claude adapter for {i}"
        assert (tmp_path / "copilot" / "agents" / f"{i}.agent.md").is_file(), f"missing copilot adapter for {i}"
        assert (tmp_path / "codex" / "agents" / f"{i}.toml").is_file(), f"missing codex adapter for {i}"
    assert (tmp_path / "AGENTS.md").is_file()
    assert (tmp_path / "CLAUDE.md").is_file()
    assert (tmp_path / "github" / "copilot-instructions.md").is_file()


def test_built_claude_agents_canonicalize_name_to_id(root, registry, aa, tmp_path):
    aa.build_targets(root, registry, tmp_path, install=False)
    for a in registry["agents"]:
        meta, body = aa.parse_frontmatter((tmp_path / "claude" / "agents" / f"{a['id']}.md").read_text(encoding="utf-8"))
        assert meta.get("name") == a["id"], f"{a['id']}: built claude name '{meta.get('name')}' != id"
        assert meta.get("description"), f"{a['id']}: built claude adapter missing description"
        assert body.strip(), f"{a['id']}: built claude adapter has empty body"


def test_built_codex_toml_has_required_keys(root, registry, aa, tmp_path):
    aa.build_targets(root, registry, tmp_path, install=False)
    for a in registry["agents"]:
        text = (tmp_path / "codex" / "agents" / f"{a['id']}.toml").read_text(encoding="utf-8")
        for key in ("name =", "description =", "model_reasoning_effort =", "sandbox_mode =", "developer_instructions ="):
            assert key in text, f"{a['id']}: codex toml missing `{key}`"


def test_built_skills_are_copied(root, registry, aa, tmp_path):
    aa.build_targets(root, registry, tmp_path, install=False)
    for s in registry["skills"]:
        assert (tmp_path / "claude" / "skills" / s["id"] / "SKILL.md").is_file(), f"skill not copied: {s['id']}"
