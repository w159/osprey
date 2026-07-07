# Writing Style

These rules apply to all prose output: documentation, emails, commit messages, README files, inline comments, policy docs, anything read by a human.

## Character Restrictions - U.S. Keyboard Only

Use only characters that exist on a standard U.S. keyboard. No exceptions.

| Banned | Codepoint | Use Instead |
|---|---|---|
| Em dash - | U+2014 | Comma, colon, parentheses, or split the sentence |
| En dash - | U+2013 | Single hyphen (-) or rewrite |
| Curly open quote " | U+201C | Straight quote (") |
| Curly close quote " | U+201D | Straight quote (") |
| Curly apostrophe ' | U+2019 | Straight apostrophe (') |
| Curly open quote ' | U+2018 | Straight apostrophe (') |
| Ellipsis ... | U+2026 | Three plain periods (...) |

Before submitting any prose, grep for U+2013, U+2014, U+2018, U+2019, U+201C, U+201D, U+2026. Zero hits required. Any of these flagged as "Bad char \uXXXX" by a linter means it does not belong.

## AI Tell Patterns - Never Use

These are the 30 patterns from the humanizer skill that mark text as AI-generated. Avoid all of them.

**Content patterns:**
- Significance inflation: "marking a pivotal moment in the evolution of" - say "was added in 2023"
- Vague attributions: "experts believe" - say "according to the Okta docs"
- Promotional adjectives: "seamless," "robust," "powerful," "cutting-edge," "game-changing"
- Formulaic challenge/thrive: "Despite challenges... continues to thrive" - use specific facts
- Superficial -ing analyses: "symbolizing... reflecting... showcasing..." - cut or source them

**Language patterns:**
- Copula avoidance: "serves as," "features," "boasts" - use "is" and "has"
- Rule of three padding: use as many items as needed, not a tidy three
- Synonym cycling: pick the right word and repeat it; consistency beats variety
- False ranges: "from the Big Bang to dark matter" - list topics directly
- Negative parallelisms: "It's not just X, it's Y" - state the point directly

**Style patterns:**
- Boldface overuse: reserve bold for actual labels or terms, not emphasis mid-paragraph
- Inline-header lists: convert to prose
- Emojis: never
- Hyphens in common compound modifiers: omit them (data driven, cross functional, client facing)
- Persuasive framing: "At its core, what matters is X" - just state X

**Communication patterns:**
- Chatbot artifacts: no "I hope this helps!", no "Let me know if you have questions!", no "Great question!"
- Sycophantic tone: no "You're absolutely right!" - respond directly
- Excessive hedging: "may" beats "could potentially possibly"
- Generic conclusions: a sentence that says nothing belongs nowhere
- Signposting: start with content, do not announce what you are about to say

**Filler:**
- "In order to" - use "to"
- "Due to the fact that" - use "because"
- "At this point in time" - use "now"

## Style Rules

- Name the actor: "The script deletes the file" not "the file is deleted" when the actor matters
- Vary sentence length: short sentences land hard, longer ones carry context, mix them
- If a sentence could appear unchanged in a hundred different AI responses, rewrite it
- Read it out loud mentally; if it sounds like a press release, rewrite it
- No sign-offs in emails: body ends at the last sentence, no "Thanks," "Best," or name

## Em Dash Replacement Options

When you feel the urge to use an em dash, pick one of these instead:
- Comma: "The fix, applied in two steps, resolved the issue."
- Colon: "One requirement: the endpoint must return 200."
- Parentheses: "The fix (applied in two steps) resolved the issue."
- Split into two sentences: "The fix resolved the issue. It required two steps."
