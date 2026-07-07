# Naming Conventions

Names are architecture. A name is a contract. It tells every future developer what something is, what it does, and where it belongs.

## Cardinal Rule

Names must describe what something IS, not how it compares to something before or after it. Names are read thousands of times by developers with no knowledge of the codebase's history. The name must stand on its own.

## Banned Patterns - Zero Tolerance

Search for these before declaring any task complete. If found, rename.

| Pattern | Why Harmful | Use Instead |
|---|---|---|
| `EnhancedWidget`, `ImprovedWidget` | Implies a non-enhanced version exists | Name for what it does: `WidgetWithValidation` |
| `NewUserService`, `OldUserService` | "New" is only new today | `UserService` - delete the old one |
| `BetterParser`, `FastParser`, `SmartParser` | Subjective, unverifiable | `StreamingParser`, `BatchParser` |
| `utils2.js`, `helpers_new.py`, `styles_final.css` | Versioned filenames signal fear | One file, one name, version control is history |
| `handleClickNew()`, `processDataV2()` | Ghost references | `handleClick()`, `processData()` |
| `temp_`, `test_`, `my_`, `foo`, `bar`, `xxx` | Placeholders that shipped | Name what it does |
| `data`, `info`, `item`, `thing`, `obj`, `val` | Semantically empty | Name the domain concept: `invoice`, `authToken` |
| `doProcess()`, `handleStuff()`, `manageThings()` | Vague verb + vague noun | `calculatePortfolioReturn()`, `syncMeetingTranscript()` |
| `_backup`, `_copy`, `_orig`, `_fixed`, `_patched` | Changelog in the filename | Strip the suffix - the current version IS the code |
| `IUserInterface`, `AbstractBaseUser` | Hungarian notation | `User` for the interface; let the type system say what kind it is |

## Positive Naming Rules

- **Describe behavior, not history**: `UserService` not `RefactoredUserService`
- **Describe what, not how (public APIs)**: `getActiveUsers()` - caller cares about result, not mechanism
- **Describe how, not what (internal helpers)**: `filterByExpirationDate()` - implementation step clarity
- **Use domain language**: if the business calls it a "portfolio rebalance," the code says `rebalancePortfolio()`
- **Be specific about scope**: `emailAddress` not `email`; `retryDelayMs` not `delay`; `maxLoginAttempts` not `max`
- **Booleans read as questions**: `isAuthenticated`, `hasPermission`, `shouldRetry`, `canEdit`
- **Collections are plural, items are singular**: `users` is an array; `user` is one element
- **Event handlers**: `onSubmit`, `handleFileUpload` - not `submitAction`, `doSubmit`
- **Constants**: `UPPER_SNAKE_CASE` - `MAX_RETRY_ATTEMPTS`, `DEFAULT_TIMEOUT_MS`
- **Acronyms follow casing rules**: `HttpClient`, `parseJson`, `userId` - not `HTTPClient`, `userID`

## Cross-Stack Consistency

The same concept uses the same noun everywhere. If the backend calls it `transaction`, then:
- Frontend type: `Transaction`
- API endpoint: `/transactions`
- Database table: `transactions`
- Variable names: `transaction`, `transactions`

Never `payment` on one side and `transaction` on the other. Never `order` in the API and `purchase` in the UI.

Maintain `docs/glossary.md` mapping business terms to canonical code names. When a new concept appears, add it to the glossary first.

## File Naming

- Non-Python files: `lowercase-kebab-case`
- Python files: `lowercase_snake_case`
- React/Vue components: `PascalCase.tsx`
- Test files: mirror the source file name with `.test.` or `test_` prefix
