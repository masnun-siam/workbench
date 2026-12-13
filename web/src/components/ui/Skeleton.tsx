// @ui-tokens
/** Placeholder rows while a list loads; hidden from screen readers, which hear the status text. */
export function ListSkeleton({ rows = 5, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div>
      <span role="status" className="visually-hidden">
        {label}
      </span>
      <div aria-hidden data-testid="list-skeleton" className="space-y-2 p-3">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}

/** One grey block; pulses unless the user prefers reduced motion. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`rounded-lg bg-line motion-safe:animate-pulse ${className}`} />;
}
