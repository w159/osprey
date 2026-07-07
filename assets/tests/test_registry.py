"""Registry integrity: the curated active set in registry/active.json must be
internally consistent and every source it points at must exist and be valid."""
from __future__ import annotations


def test_registry_has_required_sections(registry):
    for key in ("agents", "skills", "plugins"):
        assert isinstance(registry.get(key), list) and registry[key], f"missing/empty section: {key}"


def test_agent_ids_unique(registry):
    ids = [a["id"] for a in registry["agents"]]
    assert len(ids) == len(set(ids)), f"duplicate agent ids: {sorted(ids)}"


def test_skill_ids_unique(registry):
    ids = [s["id"] for s in registry["skills"]]
    assert len(ids) == len(set(ids)), f"duplicate skill ids: {sorted(ids)}"


def test_plugin_ids_unique(registry):
    ids = [p["id"] for p in registry["plugins"]]
    assert len(ids) == len(set(ids)), f"duplicate plugin ids: {sorted(ids)}"


def test_agent_sources_exist_and_are_valid(root, registry, aa):
    for a in registry["agents"]:
        p = root / a["source"]
        assert p.is_file(), f"{a['id']}: missing source {a['source']}"
        meta, body = aa.parse_frontmatter(p.read_text(encoding="utf-8"))
        assert meta.get("name"), f"{a['id']}: source frontmatter missing 'name'"
        assert meta.get("description") or a.get("description"), f"{a['id']}: no description"
        assert body.strip(), f"{a['id']}: empty agent body"


def test_agent_sources_live_under_agents_dir(registry):
    for a in registry["agents"]:
        assert a["source"].startswith("agents/"), f"{a['id']}: source not under agents/ ({a['source']})"


def test_skill_sources_have_valid_skill_md(root, registry, aa):
    for s in registry["skills"]:
        skill_md = root / s["source"] / "SKILL.md"
        assert skill_md.is_file(), f"{s['id']}: missing {s['source']}/SKILL.md"
        meta, body = aa.parse_frontmatter(skill_md.read_text(encoding="utf-8"))
        assert meta.get("name") and meta.get("description"), f"{s['id']}: SKILL.md needs name + description"
        assert body.strip(), f"{s['id']}: empty SKILL.md body"


def test_plugin_sources_exist(root, registry):
    for p in registry["plugins"]:
        assert (root / p["source"]).is_dir(), f"{p['id']}: missing plugin dir {p['source']}"
