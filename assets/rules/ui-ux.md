# UI / UX

## Design System

One design system per project. Default stack: Tailwind + shadcn/ui + Radix UI primitives. Never mix in MUI, Bootstrap, or Chakra.

**Henssler brand colors - apply to every Henssler deliverable without being asked:**
- Dark green: `#154734`
- Gold: `#C49A22`

All visual values flow from the token system. Zero arbitrary Tailwind values (`text-[13px]`, `p-[7px]`, `bg-[#3a7fc2]` are all banned). Use only theme-aware color classes like `text-foreground`, `bg-primary`, `border-border`.

## Atomic Design Hierarchy

```
atoms/       - Stateless pure UI: Button, Badge, Icon
molecules/   - Composed atoms: FormField, SearchInput, StatCard
organisms/   - Complex sections with local state: DataTable, Modal, SideNav
templates/   - Page scaffolding: DashboardLayout, AuthLayout
pages/       - Route-level components - only data fetching happens here
```

`components/ui/` is the shadcn/ui directory. Do not modify these files directly. Wrap and extend instead.

## Required States

Every data-driven surface handles all four states before shipping:

| State | Requirement |
|---|---|
| Loading | Skeleton mirroring content layout - no spinners in content areas |
| Empty | Contextual message + actionable CTA - not just "No data found" |
| Error | Human-readable message + retry action + error reference code |
| Success | Inline confirmation or toast depending on scope |

Skeletons must match the real content's dimensions exactly. Users must not experience layout shift when content loads.

## Form Handling

React Hook Form + Zod. Never build manual form state.

- Validate on blur for individual fields, on submit for the form
- Error messages appear directly below the offending field using `FormMessage`
- Never use alerts or toasts for field-level validation errors
- Disable submit until form has been modified (dirty state)

## Interaction States

Every interactive element has all six states defined:

| State | Treatment |
|---|---|
| Default | Base styling |
| Hover | Subtle background shift or shadow increase - never change layout |
| Focus | Visible ring (`ring-2 ring-ring ring-offset-2`) - obvious for keyboard users |
| Active | Slight scale (`active:scale-[0.98]`) or darkened background |
| Disabled | `opacity-50`, `cursor-not-allowed`, no hover effects |
| Loading | Replace content with spinner - maintain element dimensions |

## Motion

All animation serves a purpose: guide attention, communicate state change, or maintain spatial context.

```
Modal enter:   fadeIn + translateY(8px to 0), 220ms, ease-out
Modal exit:    fadeOut + translateY(0 to 6px), 160ms, ease-in
Step complete: crossfades from spinner to checkmark, 200ms
Progress bar:  width transition 400ms ease-in-out
```

All motion must be suppressed when `prefers-reduced-motion: reduce` is active. No animation should exceed 500ms unless it is a continuous indicator.

## Accessibility - WCAG 2.1 AA Mandatory

- Color contrast: 4.5:1 text, 3:1 large text / UI components
- Keyboard navigable - no mouse-only interactions
- Focus ring visible and not obscured
- All interactive elements have accessible name (`aria-label` or `aria-labelledby`)
- Form errors announced by screen readers (`aria-describedby` + `aria-invalid`)
- Page has `<h1>` and logical heading hierarchy
- Touch targets: minimum 44x44px (WCAG 2.5.5)

Modal pattern:
```tsx
<div
  role="dialog"
  aria-modal="true"
  aria-labelledby={titleId}
  aria-describedby={descId}
>
```

## Responsive

Mobile-first breakpoints: `sm:640 md:768 lg:1024 xl:1280 2xl:1536`. No horizontal scroll on any viewport 320px or wider.

## Component File Pattern

```tsx
// COMPONENT: StatCard
interface StatCardProps extends React.ComponentProps<typeof Card> {
  title: string;
  value: string | number;
}

function StatCard({ title, value, className, ...props }: StatCardProps) {
  return (
    <Card className={cn("transition-shadow hover:shadow-md", className)} {...props}>
      ...
    </Card>
  );
}

export { StatCard };
export type { StatCardProps };
```

- Props interface always explicitly typed and exported
- `className` always accepted and merged via `cn()`
- Remaining props always spread to root element
- Section comments at logical breakpoints
