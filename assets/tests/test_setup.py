"""Tests for the orchestrate setup verb (scripts/setup.py).

setup.py wires a coding agent's config dir to the workspace. These tests exercise
its planning + apply logic on throwaway temp dirs — never touching real homes."""

from __future__ import annotations

import json
import os


def test_find_root(setup, root):
    assert setup.find_root(root / "tests") == root


def test_plan_classifies_each_case(setup, tmp_path):
    ws = tmp_path / "ws"
    (ws / "agents").mkdir(parents=True)
    home = tmp_path / "home"
    home.mkdir()

    # nothing there yet -> link
    assert setup.plan_link(ws, home / "agents", "agents")["action"] == "link"

    # workspace lacks the subdir -> skip
    assert setup.plan_link(ws, home / "commands", "commands")["action"] == "skip"

    # a real dir present -> backup+link
    (home / "agents").mkdir()
    assert setup.plan_link(ws, home / "agents", "agents")["action"] == "backup+link"

    # already correctly symlinked -> ok
    (home / "agents").rmdir()
    (home / "agents").symlink_to(ws / "agents")
    assert setup.plan_link(ws, home / "agents", "agents")["action"] == "ok"

    # symlink pointing elsewhere -> relink
    (home / "agents").unlink()
    other = tmp_path / "other"
    other.mkdir()
    (home / "agents").symlink_to(other)
    assert setup.plan_link(ws, home / "agents", "agents")["action"] == "relink"


def test_apply_backs_up_real_dir_then_links(setup, tmp_path):
    ws = tmp_path / "ws"
    (ws / "agents").mkdir(parents=True)
    (ws / "agents" / "new.md").write_text("new")
    home = tmp_path / "home"
    (home / "agents").mkdir(parents=True)
    (home / "agents" / "old.md").write_text("old")

    action = setup.plan_link(ws, home / "agents", "agents")
    setup.apply_link(action, "TS")

    link = home / "agents"
    assert link.is_symlink()
    assert os.path.realpath(link) == os.path.realpath(ws / "agents")
    # the previous real dir is preserved in the backup, not lost
    assert (home / "agents.backup-TS" / "old.md").read_text() == "old"
    # and the live link now exposes the workspace content
    assert (link / "new.md").read_text() == "new"


def test_dry_run_does_not_mutate(setup, tmp_path):
    ws = tmp_path / "ws"
    (ws / "agents").mkdir(parents=True)
    home = tmp_path / "home"
    (home / "agents").mkdir(parents=True)
    setup.plan_link(ws, home / "agents", "agents")  # planning only
    assert not (home / "agents").is_symlink()  # unchanged


# ---------------------------------------------------------------------------
# Selective symlinking tests
# ---------------------------------------------------------------------------


def _make_fake_workspace(tmp_path, n_total_agents=10, n_total_skills=8):
    """Build a throwaway workspace with N total agents/skills on disk."""
    ws = tmp_path / "ws"
    (ws / "agents").mkdir(parents=True)
    (ws / "skills").mkdir(parents=True)
    (ws / "commands").mkdir(parents=True)
    (ws / "registry").mkdir(parents=True)
    for i in range(n_total_agents):
        (ws / "agents" / f"agent-{i:02d}.md").write_text(
            f"---\nname: agent-{i:02d}\n---\n"
        )
    for i in range(n_total_skills):
        (ws / "skills" / f"skill-{i:02d}").mkdir()
        (ws / "skills" / f"skill-{i:02d}" / "SKILL.md").write_text(
            "---\nname: x\ndescription: y\n---\n"
        )
    return ws


def _make_registry(ws, active_agent_ids, active_skill_ids):
    """Write a registry/active.json into ws using the given active id lists."""
    agents = [{"id": aid, "source": f"agents/{aid}.md"} for aid in active_agent_ids]
    skills = [{"id": sid, "source": f"skills/{sid}"} for sid in active_skill_ids]
    reg = {"agents": agents, "skills": skills, "plugins": []}
    (ws / "registry" / "active.json").write_text(json.dumps(reg))
    # Create the source files if they don't exist (active subset may differ from total).
    for aid in active_agent_ids:
        p = ws / "agents" / f"{aid}.md"
        if not p.exists():
            p.write_text(f"---\nname: {aid}\n---\n")
    for sid in active_skill_ids:
        d = ws / "skills" / sid
        d.mkdir(exist_ok=True)
        (d / "SKILL.md").write_text("---\nname: x\ndescription: y\n---\n")
    return reg


def test_selective_apply_creates_real_dir_with_active_symlinks(setup, tmp_path):
    """After apply, <home>/agents is a real dir containing exactly the active symlinks."""
    ws = _make_fake_workspace(tmp_path, n_total_agents=10, n_total_skills=6)
    active_agents = ["agent-00", "agent-02", "agent-05"]
    active_skills = ["skill-01", "skill-03"]
    _make_registry(ws, active_agents, active_skills)

    home = tmp_path / "home"
    home.mkdir()

    registry = setup.load_registry(ws)
    active_agent_items = setup._active_agents(registry)
    active_skill_items = setup._active_skills(registry)

    for sub, active_items in [
        ("agents", active_agent_items),
        ("skills", active_skill_items),
    ]:
        plan = setup.plan_selective(ws, home, sub, active_items)
        setup.apply_selective(plan, ws, "TS")

    agents_dir = home / "agents"
    assert agents_dir.is_dir() and not agents_dir.is_symlink(), (
        "agents/ must be a real dir"
    )
    links = list(agents_dir.iterdir())
    assert len(links) == 3, f"expected 3 active agent links, got {len(links)}"
    for aid in active_agents:
        link_path = agents_dir / f"{aid}.md"
        assert link_path.is_symlink(), f"{aid}.md must be a symlink"
        assert os.path.realpath(link_path) == os.path.realpath(
            ws / "agents" / f"{aid}.md"
        )

    skills_dir = home / "skills"
    assert skills_dir.is_dir() and not skills_dir.is_symlink()
    skill_links = list(skills_dir.iterdir())
    assert len(skill_links) == 2
    for sid in active_skills:
        link_path = skills_dir / sid
        assert link_path.is_symlink()
        assert os.path.realpath(link_path) == os.path.realpath(ws / "skills" / sid)


def test_selective_apply_converts_wholesale_symlink(setup, tmp_path):
    """A pre-existing wholesale symlink is backed up and replaced with a real selective dir."""
    ws = _make_fake_workspace(tmp_path, n_total_agents=10, n_total_skills=6)
    active_agents = ["agent-00", "agent-01"]
    _make_registry(ws, active_agents, [])

    home = tmp_path / "home"
    home.mkdir()
    # Simulate existing wholesale symlink.
    (home / "agents").symlink_to(ws / "agents")

    registry = setup.load_registry(ws)
    active_items = setup._active_agents(registry)
    plan = setup.plan_selective(ws, home, "agents", active_items)

    assert plan["action"] == "convert_wholesale"
    assert plan["exposed_count"] == 10  # all workspace agents were exposed

    setup.apply_selective(plan, ws, "TS2")

    agents_dir = home / "agents"
    assert agents_dir.is_dir() and not agents_dir.is_symlink(), (
        "must be a real dir after conversion"
    )
    # Backup of the wholesale symlink must exist.
    backup = home / "agents.wholesale-backup-TS2"
    assert backup.is_symlink(), "wholesale symlink must be backed up"
    # Only active agents exposed.
    links = list(agents_dir.iterdir())
    assert len(links) == 2
    assert {p.name for p in links} == {"agent-00.md", "agent-01.md"}


def test_selective_apply_removes_stale_links(setup, tmp_path):
    """Stale workspace-pointing symlinks not in the active set are removed."""
    ws = _make_fake_workspace(tmp_path, n_total_agents=5, n_total_skills=3)
    active_agents = ["agent-00"]
    _make_registry(ws, active_agents, [])

    home = tmp_path / "home"
    agents_dir = home / "agents"
    agents_dir.mkdir(parents=True)
    # Pre-populate with two workspace-pointing symlinks (simulating a prior larger active set).
    (agents_dir / "agent-00.md").symlink_to(ws / "agents" / "agent-00.md")
    (agents_dir / "agent-04.md").symlink_to(ws / "agents" / "agent-04.md")

    registry = setup.load_registry(ws)
    active_items = setup._active_agents(registry)
    plan = setup.plan_selective(ws, home, "agents", active_items)

    assert plan["action"] == "update"
    assert "agent-04.md" in plan["to_remove"]

    setup.apply_selective(plan, ws, "TS3")

    remaining = {p.name for p in agents_dir.iterdir()}
    assert remaining == {"agent-00.md"}, f"stale link not removed; found: {remaining}"


def test_selective_plan_ok_when_up_to_date(setup, tmp_path):
    """plan_selective returns 'ok' when the dir already has exactly the active symlinks."""
    ws = _make_fake_workspace(tmp_path, n_total_agents=5, n_total_skills=3)
    active_agents = ["agent-00", "agent-02"]
    _make_registry(ws, active_agents, [])

    home = tmp_path / "home"
    agents_dir = home / "agents"
    agents_dir.mkdir(parents=True)
    (agents_dir / "agent-00.md").symlink_to(ws / "agents" / "agent-00.md")
    (agents_dir / "agent-02.md").symlink_to(ws / "agents" / "agent-02.md")

    registry = setup.load_registry(ws)
    active_items = setup._active_agents(registry)
    plan = setup.plan_selective(ws, home, "agents", active_items)

    assert plan["action"] == "ok"
