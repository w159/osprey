"""The live health gate: validate_workspace must report zero ERROR-severity
problems. Warnings (inactive source material) are expected and allowed."""
from __future__ import annotations


def test_no_validation_errors(root, aa):
    problems = aa.validate_workspace(root)
    errors = [p for p in problems if p.severity == "error"]
    detail = "\n".join(f"  {p.code} {p.path}: {p.message}" for p in errors)
    assert not errors, f"validate_workspace reported errors:\n{detail}"


def test_warnings_are_well_formed(root, aa):
    # Every problem must carry the four fields the CLI/JSON output depends on.
    for p in aa.validate_workspace(root):
        d = p.as_dict()
        assert set(d) == {"severity", "code", "path", "message"}
        assert d["severity"] in {"error", "warning"}
        assert d["code"] and d["message"]
