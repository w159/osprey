"""Tests for the codebase-brain skill: SessionStart loader, Stop self-validation gate,
the gated installer, and registry/skill wiring.

The contract under test:
  * load_brain  — injects a repo's committed brain, silent on un-onboarded repos, never errors out.
  * validate_gate — blocks a BARE completion claim once, allows anything with evidence, loop-guarded.
  * install_hooks — merge-without-clobber + idempotent + backup (same contract as orchestrate).
"""

from __future__ import annotations

import io
import json
from contextlib import redirect_stdout


# --------------------------------------------------------------------------- load_brain


def _make_brain(root, *, invariants=None, memory=None, knowledge=None):
    """Scaffold a .agents/ brain under `root` for the loader to read."""
    kdir = root / ".agents" / "knowledge"
    mdir = root / ".agents" / "memory"
    kdir.mkdir(parents=True)
    mdir.mkdir(parents=True)
    if invariants is not None:
        (kdir / "invariants.md").write_text(invariants, encoding="utf-8")
    if memory is not None:
        (mdir / "MEMORY.md").write_text(memory, encoding="utf-8")
    for name, body in (knowledge or {}).items():
        (kdir / name).write_text(body, encoding="utf-8")


def test_loader_none_without_brain(cb_loader, tmp_path):
    assert cb_loader.build_context(tmp_path) is None


def test_loader_none_with_empty_agents_dir(cb_loader, tmp_path):
    (tmp_path / ".agents").mkdir()
    assert cb_loader.build_context(tmp_path) is None


def test_loader_injects_invariants_and_memory(cb_loader, tmp_path):
    _make_brain(
        tmp_path,
        invariants="# Invariants\n- never raw SQL in handlers",
        memory="# Memory\n- [why-x](why-x.md) — chose X over Y",
        knowledge={"architecture.md": "# Layers\nrequest -> service -> repo"},
    )
    ctx = cb_loader.build_context(tmp_path)
    assert ctx is not None
    assert "never raw SQL in handlers" in ctx  # invariants in full
    assert "chose X over Y" in ctx  # memory index
    assert "architecture.md" in ctx  # knowledge listed
    assert "Layers" in ctx  # ...with its first heading
    # invariants must not also appear in the on-demand listing
    assert ctx.count("invariants.md") == 1


def test_loader_truncates_oversized_memory(cb_loader, tmp_path):
    big = "# Memory\n" + ("- x\n" * 5000)
    _make_brain(tmp_path, memory=big)
    ctx = cb_loader.build_context(tmp_path)
    assert "truncated" in ctx
    assert len(ctx) < len(big)


def test_loader_main_silent_without_brain(cb_loader, tmp_path, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_loader.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_loader_main_emits_sessionstart_context(cb_loader, tmp_path, monkeypatch):
    _make_brain(tmp_path, invariants="# Invariants\n- keep migrations append-only")
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_loader.main()
    assert rc == 0
    hso = json.loads(buf.getvalue())["hookSpecificOutput"]
    assert hso["hookEventName"] == "SessionStart"
    assert "append-only" in hso["additionalContext"]


def test_loader_main_off_switch(cb_loader, tmp_path, monkeypatch):
    _make_brain(tmp_path, invariants="# Invariants\n- something")
    monkeypatch.setenv("CODEBASE_BRAIN_LOAD", "off")
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_loader.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_loader_main_bad_json_passthrough(cb_loader, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO("not json"))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_loader.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- validate_gate

BARE_CLAIMS = [
    "All done, the bug is fixed.",
    "That should work now.",
    "The feature is working.",
    "Resolved — good to go.",
    "Successfully implemented the endpoint.",
]

CLAIMS_WITH_EVIDENCE = [
    "Fixed it. Ran `pytest`: 12 passed.",
    "Done — verified against auth.py:42.",
    "It works now; output:\n```\nOK\n```",
    "Resolved. Tests passing on CI.",
    "Implemented and confirmed: exit code 0.",
]

NON_CLAIMS = [
    "Here is the plan for the refactor.",
    "I'm looking into the failing test.",
    "What database does this project use?",
    "Next I'll add the migration.",
]


def test_gate_blocks_bare_claims(cb_gate):
    for msg in BARE_CLAIMS:
        assert cb_gate.verdict(msg) is not None, msg


def test_gate_allows_claims_with_evidence(cb_gate):
    for msg in CLAIMS_WITH_EVIDENCE:
        assert cb_gate.verdict(msg) is None, msg


def test_gate_ignores_non_claims(cb_gate):
    for msg in NON_CLAIMS:
        assert cb_gate.verdict(msg) is None, msg


def test_gate_empty_message(cb_gate):
    assert cb_gate.verdict("") is None
    assert cb_gate.verdict(None) is None


def test_gate_main_emits_block(cb_gate, monkeypatch):
    monkeypatch.delenv("CODEBASE_BRAIN_GATE", raising=False)
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(
            json.dumps(
                {
                    "last_assistant_message": "All done, it's fixed.",
                    "stop_hook_active": False,
                }
            )
        ),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_gate.main()
    assert rc == 0
    out = json.loads(buf.getvalue())
    assert out["decision"] == "block"
    assert "evidence" in out["reason"].lower()


def test_gate_main_loop_guard(cb_gate, monkeypatch):
    """stop_hook_active means we already nudged once — never re-block."""
    monkeypatch.delenv("CODEBASE_BRAIN_GATE", raising=False)
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(
            json.dumps(
                {
                    "last_assistant_message": "All done, it's fixed.",
                    "stop_hook_active": True,
                }
            )
        ),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_main_off_switch(cb_gate, monkeypatch):
    monkeypatch.setenv("CODEBASE_BRAIN_GATE", "off")
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(
            json.dumps(
                {
                    "last_assistant_message": "All done, it's fixed.",
                    "stop_hook_active": False,
                }
            )
        ),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_main_allows_evidenced_claim(cb_gate, monkeypatch):
    monkeypatch.delenv("CODEBASE_BRAIN_GATE", raising=False)
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(
            json.dumps(
                {
                    "last_assistant_message": "Fixed. Ran pytest: 5 passed.",
                    "stop_hook_active": False,
                }
            )
        ),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = cb_gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- install_hooks


def test_cb_installer_specs_resolve_to_real_scripts(cb_installer):
    for hid, (_event, _matcher, script, _extra) in cb_installer.HOOK_SPECS.items():
        assert (cb_installer.HOOKS_DIR / script).is_file(), f"{hid}: {script} missing"


def test_cb_installer_merge_idempotent_and_nonclobbering(cb_installer, tmp_path):
    settings_file = tmp_path / "settings.json"
    settings_file.write_text(
        json.dumps(
            {
                "theme": "dark",
                "hooks": {
                    "SessionStart": [
                        {"hooks": [{"type": "command", "command": "bash existing.sh"}]}
                    ],
                    "Stop": [
                        {"hooks": [{"type": "command", "command": "bash other.sh"}]}
                    ],
                },
            }
        )
    )
    s = cb_installer.load_settings(settings_file)
    sel = list(cb_installer.HOOK_SPECS)
    assert cb_installer.apply_install(s, sel) == 2  # two installed
    assert cb_installer.apply_install(s, sel) == 0  # idempotent
    assert s["theme"] == "dark"
    # co-located unrelated handlers preserved alongside ours
    start = [h["command"] for g in s["hooks"]["SessionStart"] for h in g["hooks"]]
    assert any("existing.sh" in c for c in start) and any(
        "load_brain.py" in c for c in start
    )
    stop = [h["command"] for g in s["hooks"]["Stop"] for h in g["hooks"]]
    assert any("other.sh" in c for c in stop) and any(
        "validate_gate.py" in c for c in stop
    )


def test_cb_installer_uninstall_preserves_colocated(cb_installer, tmp_path):
    settings_file = tmp_path / "s.json"
    settings_file.write_text(
        json.dumps(
            {
                "hooks": {
                    "Stop": [
                        {"hooks": [{"type": "command", "command": "bash other.sh"}]}
                    ],
                }
            }
        )
    )
    s = cb_installer.load_settings(settings_file)
    cb_installer.apply_install(s, list(cb_installer.HOOK_SPECS))
    removed = cb_installer.apply_uninstall(s, list(cb_installer.HOOK_SPECS))
    assert removed >= 2
    assert "SessionStart" not in s["hooks"]  # our load hook's group emptied + dropped
    stop = [h["command"] for g in s["hooks"].get("Stop", []) for h in g["hooks"]]
    assert any("other.sh" in c for c in stop)  # co-located preserved
    assert not any("validate_gate.py" in c for c in stop)


def test_cb_installer_rejects_bad_json(cb_installer, tmp_path):
    import pytest

    bad = tmp_path / "bad.json"
    bad.write_text("{not valid")
    with pytest.raises(SystemExit):
        cb_installer.load_settings(bad)


# --------------------------------------------------------------------------- registry + skill wiring


def test_codebase_brain_registered(registry):
    ids = {s["id"] for s in registry.get("skills", [])}
    assert "codebase-brain" in ids


def test_codebase_brain_skill_has_frontmatter(root):
    skill = root / "skills" / "codebase-brain" / "SKILL.md"
    assert skill.is_file()
    text = skill.read_text(encoding="utf-8")
    assert text.startswith("---")
    assert "name: codebase-brain" in text
    assert "description:" in text
