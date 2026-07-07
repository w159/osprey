# Verification Protocol

The job is not done when it should work. It is done when it is verified working with evidence shown.

## The Loop - Every Non-Trivial Task

```
Research -> Document -> Implement -> Verify -> Report
```

Skipping steps is the most common failure mode.

1. **Research** - Restate the problem in your own words. Name the unknowns.
2. **Document** - Look up the actual API/syntax via Context7 or Microsoft Learn. Also look up the actual state you depend on: a schema or field's location, whether a prior step actually ran, whether a component is wired, registered, or deployed, file paths, and the environment a command runs in. Do not reconstruct any of this from memory. Memory is a hypothesis, not evidence.
3. **Implement** - Write the code. Comment the why, not the what.
4. **Verify** - Run it. Capture output. Confirm it matches expectation.
5. **Report** - Show what changed, what you ran, what came back. Every completion or outcome claim must carry its evidence in the same message: the exact command and actual output, or file:line. A claim whose evidence is in a different message, a prior session, or "trust me" does not count.

Steps 1 and 2 are cheap. Skipping them creates an expensive debug loop and burns trust.

## Completion Checklist

Before claiming any task complete, verify all that apply:

1. Did I run it? Show the exact command and actual output.
2. Did it return what was expected? If output differs, that is a bug - fix it now.
3. Did I check an error path? Empty input, bad auth, missing file, network failure - at least one.
4. Is the workspace clean? No half-written files, broken imports, console.log debris.
5. Did I look at the result with fresh eyes? "No error" does not mean "correct."
6. Did I rely on any assumed external fact (a field's location, a schema shape, whether a prior step actually ran, whether something is wired/registered)? If yes, I verified it against the live source before depending on it - not from a passing unit test or from memory.

**Frontend:**
- Loading, empty, error, success states all rendered and confirmed
- Browser console clean - no warnings, no errors
- Hot reload picked up the change - confirmed by visiting the route
- Responsive at mobile width

**Backend:**
- Endpoint hit with curl or equivalent, response body inspected
- DB writes verified by reading them back
- Logs checked for silent failures
- Auth path tested, not just the happy path

## Blocked Format

If genuinely blocked, use this format exactly and nothing else:

```
BLOCKED: [specific blocker]
Tried: [A, B, C]
Need: [decision / credential / access / clarification]
```

## Unverified Claims

If the environment prevents running code, say so explicitly:

> I have not verified this. To test: [exact command]. Expected output: [X].

Never say "fixed," "working," "should work," "done," or "resolved" without evidence. This ban also covers the predictive forms used to evade it: "should work," "should fix," "should resolve," "this resolves," "this fixes," "the mechanism should work," "should be able to." A prediction is not a result. If the change has not been run, the only allowed form is the line above, verbatim: "I have not verified this. To test: [exact command]. Expected output: [X]."
