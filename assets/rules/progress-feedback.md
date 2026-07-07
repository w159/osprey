# Progress Feedback

Users must never stare at a frozen screen. Every operation that is not instantaneous (<100ms) must communicate progress.

## The Three Tiers

| Tier | Latency | Pattern | Components |
|---|---|---|---|
| Instant | < 300ms | Optimistic UI + subtle transition | Sonner toast confirmation |
| Brief | 300ms - 3s | Loading indicator in place | Button loading state, Skeleton |
| Extended | > 3s | Full progress modal with step detail | Dialog-based progress tracker |

## Tier 1 - Instant (<300ms)

Optimistic updates: change the UI immediately as if the operation succeeded. Roll back on failure.

```typescript
async function handleToggleFavorite(itemId: string) {
  setFavorites(prev => toggleItem(prev, itemId)); // optimistic

  try {
    await api.toggleFavorite(itemId);
    toast.success("Updated favorites");
  } catch {
    setFavorites(prev => toggleItem(prev, itemId)); // rollback
    toast.error("Failed to update favorites", {
      action: { label: "Retry", onClick: () => handleToggleFavorite(itemId) },
    });
  }
}
```

## Tier 2 - Brief (300ms - 3s)

Button loading state - preserve width, change text to describe the action:

```tsx
<Button disabled={isSubmitting} className="min-w-[120px]">
  {isSubmitting ? (
    <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving...</>
  ) : "Save Changes"}
</Button>
```

Skeleton loading mirrors the real content's exact layout. Users must not experience layout shift when content loads.

Never show a skeleton for longer than 5 seconds. If loading exceeds 5 seconds, transition to Tier 3.

## Tier 3 - Extended (>3s)

Progress modal communicates:
1. What is happening - the operation name
2. Where we are - which step is active
3. How far along - percentage or step count
4. What completed - checkmarks on finished steps
5. What remains - visible upcoming steps
6. What went wrong - inline error per step with retry option

### Step Status Types

| Status | Indicator | Color |
|---|---|---|
| `completed` | Filled circle with checkmark | `--color-success-500` |
| `active` | Spinning arc | `--color-primary-600` |
| `pending` | Hollow circle | `--color-neutral-300` |
| `failed` | Filled circle with x | `--color-danger-500` |

### TypeScript Interface

```typescript
type StepStatus = "pending" | "active" | "completed" | "failed";

interface ProgressStep {
  id:      string;
  label:   string;
  status:  StepStatus;
  detail?: string;  // live message for active; result summary for completed
}

interface ProgressModalProps {
  open:          boolean;
  title:         string;
  steps:         ProgressStep[];
  cancelLabel?:  string;
  onCancel:      () => void | Promise<void>;
  isCancelling?: boolean;
  onComplete?:   () => void;
}
```

### Cancellation

```
User clicks Cancel
  -> onCancel() fires
  -> isCancelling = true (disables button, shows spinner)
  -> Caller sends cancellation signal to backend
  -> Backend emits CancellationAckEvent
  -> open = false, modal unmounts
  -> On 5s timeout: show error state, re-enable Cancel button
```

The modal never self-closes. It always defers to the caller via `onCancel`. The cancel button is never hidden, only disabled while `isCancelling=true`.

### Backend SSE Contract

```typescript
interface StepProgressEvent   { type: "step_update"; stepId: string; status: StepStatus; detail?: string; }
interface OperationComplete   { type: "complete"; result?: unknown; }
interface OperationError      { type: "error"; stepId: string; message: string; }
interface CancellationAck     { type: "cancelled"; }
```

Backend must honor cancellation within 2 seconds.

## Decision Matrix

| Operation | Expected Latency | Pattern |
|---|---|---|
| Toggle, checkbox, switch | Instant | Optimistic + toast |
| Save form (simple) | < 1s | Button loading + success toast |
| Save form (complex) | 1-3s | Button loading + inline progress |
| Page navigation | < 500ms | Route transition skeleton |
| Data table load | 1-3s | Full table skeleton |
| Search / filter | 300ms-2s | Debounce + inline skeleton |
| File upload (small) | 1-5s | Inline progress bar |
| File upload (large) | 5s-5m | Progress modal with speed/ETA |
| Report generation | 3s-60s | Progress modal with steps |
| Bulk import/export | 5s-10m | Progress modal with steps + row count |
| AI / ML processing | 5s-5m | Progress modal with steps + activity log |
| Background job (fire and forget) | N/A | Toast with "View progress" link |
