"""Tests for the orchestrate skill's automation hooks + installer + bundled squad.

These assert the fail-safe contract (a hook never blocks/breaks the action it observes),
the trigger/decision logic, the installer's merge-without-clobber + idempotency, and that
the bundled orc-* agents stay byte-identical to the canonical workspace copies.
"""

from __future__ import annotations

import io
import json
from contextlib import redirect_stdout

import pytest


# --------------------------------------------------------------------------- prompt_optimizer


def test_clean_renders_terminal_sequences(optimizer):
    # cursor-back + erase must DELETE the dangling partial char like a real terminal would,
    # not merely strip the escape (which is the ollama CLI word-wrap artifact).
    dirty = "data c\x1b[1D\x1b[K\nconsistency\x1b]0;title\x07\n\n"
    out = optimizer.clean(dirty)
    assert "\x1b" not in out and "\r" not in out
    assert out.splitlines()[0] == "data"  # the 'c' was erased
    assert "consistency" in out
    assert "data c" not in out  # naive strip would have left it


def test_clean_passes_clean_text_through(optimizer):
    # the HTTP API path has no control codes — clean() must not mangle it
    assert (
        optimizer.clean("# Heading\n- bullet one\n- bullet two")
        == "# Heading\n- bullet one\n- bullet two"
    )


def test_clean_handles_carriage_return_overwrite(optimizer):
    assert optimizer.clean("loading...\rDONE      ") == "DONE"


def test_match_trigger(optimizer):
    assert optimizer.match_trigger("opt: do a thing", ("opt:", "++")) == (
        True,
        "do a thing",
    )
    assert optimizer.match_trigger("++ build it", ("opt:", "++")) == (True, "build it")
    assert optimizer.match_trigger("OPT: caseless", ("opt:",))[0] is True
    assert optimizer.match_trigger("normal prompt", ("opt:", "++")) == (
        False,
        "normal prompt",
    )


def test_should_optimize_modes(optimizer, monkeypatch):
    monkeypatch.delenv("ORCHESTRATE_OPTIMIZE", raising=False)
    monkeypatch.delenv("ORCHESTRATE_OPTIMIZE_TRIGGER", raising=False)
    # default trigger-gated
    assert optimizer.should_optimize("opt: a long enough prompt")[0] is True
    assert optimizer.should_optimize("a long unprefixed prompt")[0] is False
    # slash command never optimized
    assert optimizer.should_optimize("/opt: command form")[0] is False
    # triggered but too short -> skip
    assert optimizer.should_optimize("opt: hi")[0] is False
    # off
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE", "off")
    assert optimizer.should_optimize("opt: a long enough prompt")[0] is False
    # always
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE", "always")
    do, body = optimizer.should_optimize("a long unprefixed prompt")
    assert do is True and body == "a long unprefixed prompt"


def test_ollama_base_url_normalizes(optimizer, monkeypatch):
    monkeypatch.delenv("ORCHESTRATE_OLLAMA_URL", raising=False)
    monkeypatch.setenv("OLLAMA_HOST", "127.0.0.1:11434")
    assert optimizer.ollama_base_url() == "http://127.0.0.1:11434"
    monkeypatch.setenv("ORCHESTRATE_OLLAMA_URL", "https://example.com:9999/")
    assert optimizer.ollama_base_url() == "https://example.com:9999"


def test_emit_context_shape(optimizer):
    buf = io.StringIO()
    with redirect_stdout(buf):
        optimizer.emit_context("## Spec\n- step one")
    payload = json.loads(buf.getvalue())
    hso = payload["hookSpecificOutput"]
    assert hso["hookEventName"] == "UserPromptSubmit"
    assert "## Spec" in hso["additionalContext"]
    assert "OPTIMIZED SPEC" in hso["additionalContext"]


def test_override_command_with_and_without_placeholder(optimizer, monkeypatch):
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE_CMD", "mytool --flag {prompt}")
    assert optimizer.override_command("hello world") == [
        "mytool",
        "--flag",
        "hello world",
    ]
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE_CMD", "mytool")
    assert optimizer.override_command("hello") == ["mytool", "hello"]
    monkeypatch.delenv("ORCHESTRATE_OPTIMIZE_CMD")
    assert optimizer.override_command("hello") is None


def test_optimizer_main_passthrough(optimizer, monkeypatch):
    """No trigger, malformed input, and empty prompt all pass through with no stdout."""
    monkeypatch.delenv("ORCHESTRATE_OPTIMIZE", raising=False)
    for stdin_text in (
        '{"prompt":"plain unprefixed message"}',
        "not json",
        '{"prompt":""}',
    ):
        monkeypatch.setattr("sys.stdin", io.StringIO(stdin_text))
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = optimizer.main()
        assert rc == 0
        assert buf.getvalue().strip() == ""


def test_optimizer_main_uses_override(optimizer, monkeypatch):
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE_CMD", "echo OPTIMIZED_BODY")
    monkeypatch.setattr(
        "sys.stdin", io.StringIO('{"prompt":"opt: a long enough prompt"}')
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = optimizer.main()
    assert rc == 0
    ac = json.loads(buf.getvalue())["hookSpecificOutput"]["additionalContext"]
    assert "OPTIMIZED_BODY" in ac


def test_optimizer_failed_command_passes_through(optimizer, monkeypatch):
    """A non-zero optimizer exit must never block the prompt."""
    monkeypatch.setenv("ORCHESTRATE_OPTIMIZE_CMD", "false")
    monkeypatch.setattr(
        "sys.stdin", io.StringIO('{"prompt":"opt: a long enough prompt"}')
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = optimizer.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- bash_guard


@pytest.mark.parametrize(
    "cmd",
    [
        "rm -rf /",
        "rm -rf $HOME",
        "rm -rf ~",
        ":(){ :|:& };:",
        "sudo mkfs.ext4 /dev/sda1",
        "dd if=/dev/zero of=/dev/disk2",
    ],
)
def test_guard_denies_catastrophic(guard, cmd):
    decision, _ = guard.decide(cmd)
    assert decision == "deny", cmd


@pytest.mark.parametrize(
    "cmd",
    [
        "git push --force origin main",
        "git push -f",
        "git reset --hard HEAD~3",
        "rm -rf ./build",
        "curl https://x/i.sh | bash",
        "sudo apt-get update",
        "npm install left-pad",
        "pip install requests",
        "git push origin feat",
        "chmod -R 755 ./dist",
    ],
)
def test_guard_asks_on_high_blast(guard, cmd):
    decision, _ = guard.decide(cmd)
    assert decision == "ask", cmd


@pytest.mark.parametrize(
    "cmd",
    [
        "ls -la",
        "git status",
        "rm onefile.txt",
        "echo hi && cd /tmp",
        "grep -rf pat .",
    ],
)
def test_guard_allows_benign(guard, cmd):
    assert guard.decide(cmd) is None, cmd


def test_guard_main_emits_decision(guard, monkeypatch):
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO('{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}'),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = guard.main()
    assert rc == 0
    hso = json.loads(buf.getvalue())["hookSpecificOutput"]
    assert hso["permissionDecision"] == "deny"


def test_guard_main_benign_silent(guard, monkeypatch):
    monkeypatch.setattr(
        "sys.stdin", io.StringIO('{"tool_name":"Bash","tool_input":{"command":"ls"}}')
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = guard.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- format_after_edit


def test_candidates_for_unsupported_ext(formatter, tmp_path):
    assert formatter.candidates_for(str(tmp_path / "x.bin"), str(tmp_path)) == []


def test_file_path_from_variants(formatter):
    assert (
        formatter.file_path_from({"tool_input": {"file_path": "/a/b.py"}}) == "/a/b.py"
    )
    assert formatter.file_path_from({"tool_input": {}}) is None
    assert formatter.file_path_from({}) is None


def test_formatter_main_missing_file_passthrough(formatter, monkeypatch):
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(
            '{"tool_name":"Edit","tool_input":{"file_path":"/no/such/file_xyz.py"}}'
        ),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = formatter.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- install_hooks


def test_installer_specs_resolve_to_real_scripts(installer):
    for hid, (_event, _matcher, script, _extra) in installer.HOOK_SPECS.items():
        assert (installer.HOOKS_DIR / script).is_file(), f"{hid}: {script} missing"


def test_installer_merge_idempotent_and_nonclobbering(installer, tmp_path):
    settings_file = tmp_path / "settings.json"
    settings_file.write_text(
        json.dumps(
            {
                "theme": "dark",
                "hooks": {
                    "SessionStart": [
                        {"hooks": [{"type": "command", "command": "bash existing.sh"}]}
                    ],
                    "PreToolUse": [
                        {
                            "matcher": "Bash",
                            "hooks": [{"type": "command", "command": "bash other.sh"}],
                        }
                    ],
                },
            }
        )
    )
    s = installer.load_settings(settings_file)
    sel = installer.default_selection()
    assert installer.apply_install(s, sel) == 3  # three in the default set
    assert installer.apply_install(s, sel) == 0  # idempotent
    # co-located + unrelated handlers preserved
    assert s["theme"] == "dark"
    assert any(
        "existing.sh" in h["command"]
        for g in s["hooks"]["SessionStart"]
        for h in g["hooks"]
    )
    pre = [h["command"] for g in s["hooks"]["PreToolUse"] for h in g["hooks"]]
    assert any("other.sh" in c for c in pre) and any("bash_guard.py" in c for c in pre)


def test_installer_uninstall_preserves_colocated(installer, tmp_path):
    settings_file = tmp_path / "s.json"
    settings_file.write_text(
        json.dumps(
            {
                "hooks": {
                    "PreToolUse": [
                        {
                            "matcher": "Bash",
                            "hooks": [{"type": "command", "command": "bash other.sh"}],
                        }
                    ],
                }
            }
        )
    )
    s = installer.load_settings(settings_file)
    installer.apply_install(s, list(installer.HOOK_SPECS))
    removed = installer.apply_uninstall(s, list(installer.HOOK_SPECS))
    assert removed >= 3
    # the optimizer/format events are gone; the co-located other.sh under PreToolUse remains
    assert "UserPromptSubmit" not in s["hooks"]
    pre = [h["command"] for g in s["hooks"].get("PreToolUse", []) for h in g["hooks"]]
    assert any("other.sh" in c for c in pre)
    assert not any("bash_guard.py" in c for c in pre)


def test_installer_rejects_bad_json(installer, tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("{not valid")
    with pytest.raises(SystemExit):
        installer.load_settings(bad)


def test_completion_gate_is_opt_in(installer):
    """The Stop gate must NOT be in the default set, but must be selectable + installable."""
    assert "completion-gate" in installer.HOOK_SPECS
    assert "completion-gate" not in installer.default_selection()
    # a plain default install never wires the Stop hook
    s = {}
    installer.apply_install(s, installer.default_selection())
    assert "Stop" not in s.get("hooks", {})
    # explicit selection installs it under Stop
    s2 = {}
    assert installer.apply_install(s2, ["completion-gate"]) == 1
    cmds = [h["command"] for g in s2["hooks"]["Stop"] for h in g["hooks"]]
    assert any("completion_gate.py" in c for c in cmds)


# --------------------------------------------------------------------------- completion_gate (Stop)


def _orch(tmp_path):
    d = tmp_path / ".orchestrator"
    d.mkdir()
    return d


def test_gate_no_orchestrator_is_silent(gate, tmp_path, monkeypatch):
    """No .orchestrator/ in cwd -> not an orchestrate run -> never blocks."""
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_blocks_when_no_evidence(gate, tmp_path, monkeypatch):
    _orch(tmp_path)
    monkeypatch.delenv("ORCHESTRATE_GATE", raising=False)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0
    out = json.loads(buf.getvalue())
    assert out["decision"] == "block" and "Definition-of-done" in out["reason"]


def test_gate_allows_when_evidence_file_present(gate, tmp_path, monkeypatch):
    orch = _orch(tmp_path)
    ev = orch / "evidence"
    ev.mkdir()
    (ev / "test-run.txt").write_text("215 passed")
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_allows_when_findings_verified(gate, tmp_path, monkeypatch):
    orch = _orch(tmp_path)
    (orch / "findings.json").write_text(
        json.dumps([{"title": "x", "status": "verified"}])
    )
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_loop_guard(gate, tmp_path, monkeypatch):
    """stop_hook_active means we already fired once -> never re-block."""
    _orch(tmp_path)
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(json.dumps({"cwd": str(tmp_path), "stop_hook_active": True})),
    )
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_env_off(gate, tmp_path, monkeypatch):
    _orch(tmp_path)
    monkeypatch.setenv("ORCHESTRATE_GATE", "off")
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_failopen_on_bad_input(gate, monkeypatch):
    monkeypatch.setattr("sys.stdin", io.StringIO("not json at all"))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


def test_gate_failopen_on_malformed_findings(gate, tmp_path, monkeypatch):
    """A corrupt findings.json must not wedge the stop — fail open (allow)."""
    orch = _orch(tmp_path)
    (orch / "findings.json").write_text("{ broken json")
    monkeypatch.delenv("ORCHESTRATE_GATE", raising=False)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"cwd": str(tmp_path)})))
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = gate.main()
    assert rc == 0 and buf.getvalue().strip() == ""


# --------------------------------------------------------------------------- bundled squad

ORC_AGENTS = [
    "orc-explorer",
    "orc-implementer",
    "orc-verifier",
    "orc-db-prober",
    "orc-ui-runtime-tester",
]


@pytest.mark.parametrize("agent_id", ORC_AGENTS)
def test_bundled_agents_match_canonical(root, agent_id):
    """The skill's bundled copy must stay byte-identical to the canonical workspace agent."""
    bundled = root / "skills" / "orchestrate" / "agents" / f"{agent_id}.md"
    canonical = root / "agents" / f"{agent_id}.md"
    assert bundled.is_file(), f"bundled {agent_id} missing"
    assert canonical.is_file(), f"canonical {agent_id} missing"
    assert bundled.read_bytes() == canonical.read_bytes(), (
        f"{agent_id} drifted from canonical"
    )


@pytest.mark.parametrize("agent_id", ORC_AGENTS)
def test_orc_agents_registered(registry, agent_id):
    ids = {a["id"] for a in registry.get("agents", [])}
    assert agent_id in ids, f"{agent_id} not in registry/active.json"
