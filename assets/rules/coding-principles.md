# Coding Principles

Apply these in every session. They are constraints, not suggestions.

## SOLID

- **Single Responsibility**: one reason to change per module, class, or function. If you can describe it using "and," split it.
- **Open/Closed**: extend with new code; do not modify stable existing code.
- **Liskov Substitution**: any subclass must be substitutable for its parent without breaking behavior.
- **Interface Segregation**: small focused interfaces. No consumer should depend on methods it does not use.
- **Dependency Inversion**: services depend on abstractions (interfaces/protocols), not concrete implementations.

## DRY

Every piece of knowledge has one authoritative home. Two functions that look alike but serve different domains and change for different reasons are not duplication - do not couple them just because the syntax overlaps.

Before writing any logic, run `search_for_pattern` (Serena) to check if it exists.

## YAGNI

Do not build abstractions for hypothetical future requirements. Solve today's problem. Premature abstraction is expensive; refactoring clean code is cheap.

## KISS

The simplest correct solution is the best solution. If a junior developer cannot understand a module within five minutes, it is too complex.

## Composition Over Inheritance

Build complex behavior by combining simple independent pieces. Prefer hooks, mixins, dependency injection, and strategy patterns over deep class hierarchies.

## Principle of Least Surprise

Code must behave exactly as a reasonable developer would expect from its name and signature. A function named `getUser()` that also modifies the database violates this principle.

## Fail Fast, Fail Loud

Detect errors at the earliest possible point. Validate inputs at every trust boundary. Never let invalid state propagate silently. An empty `catch` block is a defect, not a pattern.

## Defensive Programming

- Validate all external input before it enters business logic - user submissions, API responses, env vars, file reads
- Use strict types everywhere: no `any`, no untyped parameters, no implicit null
- Make illegal states unrepresentable through discriminated unions and required fields
- Prefer immutability by default; mutate only when there is a measured performance reason

## Boy Scout Rule

Leave every file cleaner than you found it. Remove dead imports. Rename unclear variables. These compound.

## File and Function Size

- Functions: 50 lines max. Decompose if longer.
- Files: 300 lines max. Split into focused sub-modules if longer.
- No god classes. No leaky abstractions. No hidden dependencies.

## Comments

Comments explain **why**, not what. The code shows the what. Section-divider comments at logical breakpoints in all scripts. No commented-out dead code - delete it.
