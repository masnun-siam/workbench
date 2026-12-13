// @ui-tokens
import type { ReactNode } from "react";
import { Dialog } from "./Dialog";

export interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  /** The current route: the sheet closes when it changes. */
  viewKey: unknown;
  footer?: ReactNode;
  children?: ReactNode;
}

/**
 * The phone "More" sheet (FR-1, G-08, G-09): the sections not in the bottom nav and
 * the shell actions, scrolling as one with a bottom fade, closed by a route change.
 */
export function MoreSheet({ open, onClose, viewKey, footer, children }: MoreSheetProps) {
  return (
    <Dialog open={open} onClose={onClose} label="More" variant="sheet" viewKey={viewKey} footer={footer}>
      <div className="relative pb-6">
        {children}
        <div
          aria-hidden
          className="pointer-events-none sticky bottom-0 -mt-6 h-6 bg-gradient-to-t from-raised to-transparent"
        />
      </div>
    </Dialog>
  );
}
