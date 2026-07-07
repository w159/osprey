"""Tests for the orchestrate doctor (scripts/doctor.py).

The doctor is the read-only health check that powers /doctor-agents and the
orchestrate skill's maintenance verbs. These tests assert the live workspace is
healthy AND that the doctor actually catches the failure classes it claims to."""

from __future__ import annotations

import json


def test_frontmatter_parser(doc):
    meta = doc.parse_frontmatter("---\nname: x\ndescription: hello\n---\nbody\n")
    assert meta == {"name": "x", "description": "hello"}
    assert doc.parse_frontmatter("no frontmatter") == {}


def test_find_root_locates_workspace(doc, root):
    assert doc.find_root(root / "tests") == root


def test_live_workspace_has_no_doctor_errors(doc, root):
    findings = doc.run_all(root)
    errors = [f for f in findings if f.severity == "error"]
    detail = "\n".join(f"  [{f.area}] {f.message}" for f in errors)
    assert not errors, f"doctor reported errors on the live workspace:\n{detail}"


def test_findings_are_well_formed(doc, root):
    for f in doc.run_all(root):
        assert f.severity in {"error", "warning", "ok"}
        assert f.area and f.message


def test_json_serializable(doc, root):
    from dataclasses import asdict

    json.dumps([asdict(f) for f in doc.run_all(root)])  # must not raise


def test_registry_check_catches_bad_frontmatter(doc, tmp_path):
    # Build a throwaway workspace whose active agent has a display-style name.
    (tmp_path / "registry").mkdir()
    (tmp_path / "agents").mkdir()
    (tmp_path / "registry" / "active.json").write_text(
        json.dumps(
            {
                "agents": [
                    {"id": "code-reviewer", "source": "agents/code-reviewer.md"}
                ],
                "skills": [],
                "plugins": [],
            }
        )
    )
    # name != id (the exact bug class the consolidation hit)
    (tmp_path / "agents" / "code-reviewer.md").write_text(
        "---\nname: Code Reviewer\ndescription: x\n---\nbody\n"
    )
    findings = doc.check_registry(tmp_path)
    assert any(f.severity == "error" and "!= id" in f.message for f in findings), (
        findings
    )


def test_registry_check_catches_missing_source(doc, tmp_path):
    (tmp_path / "registry").mkdir()
    (tmp_path / "registry" / "active.json").write_text(
        json.dumps(
            {
                "agents": [{"id": "ghost", "source": "agents/ghost.md"}],
                "skills": [],
                "plugins": [],
            }
        )
    )
    findings = doc.check_registry(tmp_path)
    assert any(
        f.severity == "error" and "source missing" in f.message for f in findings
    )


# ---------------------------------------------------------------------------
# check_runtime_bloat tests
# ---------------------------------------------------------------------------


def _make_bloat_workspace(
    tmp_path, n_agents=20, n_skills=15, active_agents=3, active_skills=2
):
    """Build a minimal workspace for bloat-check testing."""
    ws = tmp_path / "ws"
    (ws / "agents").mkdir(parents=True)
    (ws / "skills").mkdir(parents=True)
    (ws / "registry").mkdir(parents=True)
    for i in range(n_agents):
        (ws / "agents" / f"a-{i:02d}.md").write_text(f"---\nname: a-{i:02d}\n---\n")
    for i in range(n_skills):
        (ws / "skills" / f"s-{i:02d}").mkdir()
    reg = {
        "agents": [
            {"id": f"a-{i:02d}", "source": f"agents/a-{i:02d}.md"}
            for i in range(active_agents)
        ],
        "skills": [
            {"id": f"s-{i:02d}", "source": f"skills/s-{i:02d}"}
            for i in range(active_skills)
        ],
        "plugins": [],
    }
    (ws / "registry" / "active.json").write_text(json.dumps(reg))
    return ws


def test_bloat_check_flags_wholesale_symlink_home(doc, tmp_path):
    """check_runtime_bloat emits a warning when agents/ is a wholesale workspace symlink."""
    ws = _make_bloat_workspace(
        tmp_path, n_agents=20, n_skills=15, active_agents=3, active_skills=2
    )
    home = tmp_path / "home"
    agents_dir = home / "agents"
    skills_dir = home / "skills"
    agents_dir.mkdir(parents=True)
    skills_dir.mkdir(parents=True)
    # Replace agents/ with a wholesale symlink into workspace (the bloat scenario).
    agents_dir.rmdir()
    agents_dir.symlink_to(ws / "agents")

    # Patch AGENT_HOMES to point at our temp home.
    original = dict(doc.AGENT_HOMES)
    doc.AGENT_HOMES["testhost"] = (home, ["agents", "commands", "skills"])
    try:
        findings = doc.check_runtime_bloat(ws)
    finally:
        doc.AGENT_HOMES.clear()
        doc.AGENT_HOMES.update(original)

    bloat_findings = [
        f
        for f in findings
        if f.severity == "warning"
        and "testhost/agents" in f.message
        and "wholesale" in f.message
    ]
    assert bloat_findings, (
        f"expected warning for wholesale agents/ symlink; got: {findings}"
    )
    assert "20 exposed" in bloat_findings[0].message
    assert "3 active" in bloat_findings[0].message


def test_bloat_check_does_not_flag_selective_home(doc, tmp_path):
    """check_runtime_bloat does NOT flag a home that already uses selective symlinking."""
    ws = _make_bloat_workspace(
        tmp_path, n_agents=20, n_skills=15, active_agents=3, active_skills=2
    )
    home = tmp_path / "home"
    agents_dir = home / "agents"
    agents_dir.mkdir(parents=True)
    # Populate with only the active symlinks.
    for i in range(3):
        (agents_dir / f"a-{i:02d}.md").symlink_to(ws / "agents" / f"a-{i:02d}.md")

    original = dict(doc.AGENT_HOMES)
    doc.AGENT_HOMES["testhost"] = (home, ["agents", "commands", "skills"])
    try:
        findings = doc.check_runtime_bloat(ws)
    finally:
        doc.AGENT_HOMES.clear()
        doc.AGENT_HOMES.update(original)

    bloat_warnings = [
        f
        for f in findings
        if f.severity in ("error", "warning")
        and "testhost" in f.message
        and "wholesale" in f.message
    ]
    assert not bloat_warnings, f"should not flag selective home; got: {bloat_warnings}"


# ---------------------------------------------------------------------------
# tool-scoping: `disallowedTools` is valid scoping, not "inherits all tools"
# ---------------------------------------------------------------------------


def _registry_with_agent(tmp_path, frontmatter: str) -> None:
    (tmp_path / "registry").mkdir()
    (tmp_path / "agents").mkdir()
    (tmp_path / "registry" / "active.json").write_text(
        json.dumps(
            {
                "agents": [{"id": "scoped", "source": "agents/scoped.md"}],
                "skills": [],
                "plugins": [],
            }
        )
    )
    (tmp_path / "agents" / "scoped.md").write_text(frontmatter)


def test_disallowed_tools_counts_as_scoping(doc, tmp_path):
    """An agent scoped via a `disallowedTools` denylist must NOT be flagged
    as 'inherits all tools' — a denylist keeps MCP/Skill access intentionally."""
    _registry_with_agent(
        tmp_path,
        "---\nname: scoped\ndescription: x\nmodel: haiku\n"
        "disallowedTools: [Write, Edit, MultiEdit, NotebookEdit]\n---\nbody\n",
    )
    findings = doc.check_registry(tmp_path)
    tool_warnings = [f for f in findings if "inherits all tools" in f.message]
    assert not tool_warnings, f"denylist agent wrongly flagged: {tool_warnings}"


def test_no_scoping_still_warns(doc, tmp_path):
    """An agent with neither `tools` nor `disallowedTools` genuinely inherits
    all tools and should still get the (warning-severity) signal."""
    _registry_with_agent(
        tmp_path,
        "---\nname: scoped\ndescription: x\nmodel: haiku\n---\nbody\n",
    )
    findings = doc.check_registry(tmp_path)
    assert any("inherits all tools" in f.message for f in findings)


# ---------------------------------------------------------------------------
# check_symlinks: a selective real dir is the intended state, not "drift"
# ---------------------------------------------------------------------------


def test_selective_dir_reported_ok_not_drift(doc, tmp_path):
    ws = _make_bloat_workspace(tmp_path, n_agents=5, active_agents=3)
    home = tmp_path / "home"
    agents_dir = home / "agents"
    agents_dir.mkdir(parents=True)
    for i in range(3):
        (agents_dir / f"a-{i:02d}.md").symlink_to(ws / "agents" / f"a-{i:02d}.md")

    original = dict(doc.AGENT_HOMES)
    doc.AGENT_HOMES.clear()
    doc.AGENT_HOMES["testhost"] = (home, ["agents"])
    try:
        findings = doc.check_symlinks(ws)
    finally:
        doc.AGENT_HOMES.clear()
        doc.AGENT_HOMES.update(original)

    drift = [f for f in findings if f.severity == "warning" and "drift" in f.message]
    oks = [f for f in findings if f.severity == "ok" and "selective dir" in f.message]
    assert not drift, f"selective dir wrongly flagged as drift: {drift}"
    assert oks, f"expected an OK 'selective dir' finding; got: {findings}"


# ---------------------------------------------------------------------------
# check_cruft: prefer git-tracked .DS_Store; fall back off-git
# ---------------------------------------------------------------------------


def test_tracked_ds_store_none_off_git(doc, tmp_path):
    """Outside a git repo, the tracked-count helper returns None so check_cruft
    falls back to an on-disk scan rather than reporting a phantom 0."""
    assert doc._git_tracked_ds_store(tmp_path) is None


def test_cruft_falls_back_to_on_disk_off_git(doc, tmp_path):
    (tmp_path / "registry").mkdir()
    (tmp_path / ".DS_Store").write_bytes(b"\x00")
    findings = doc.check_cruft(tmp_path)
    assert any(f.severity == "warning" and "on disk" in f.message for f in findings), (
        findings
    )
