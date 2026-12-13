// @ui-tokens
import { cloneElement, useId, type ReactElement } from "react";

interface ControlProps {
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
  required?: boolean;
}

export interface FieldProps {
  label: string;
  /** One line under the control. */
  help?: string;
  /** Shown under the control, announced, and sets aria-invalid. */
  error?: string | null;
  required?: boolean;
  className?: string;
  /** The single control: an input, a Select, a textarea… */
  children: ReactElement<ControlProps>;
}

/** Label, help and error bound to their control (FR-16). */
export function Field({ label, help, error, required, className = "", children }: FieldProps) {
  const autoId = useId();
  const id = children.props.id ?? autoId;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [children.props["aria-describedby"], help ? helpId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={`space-y-1 ${className}`}>
      <label htmlFor={id} className="block text-caption font-medium text-fg">
        {label}
        {required && (
          <span className="ml-0.5 text-danger" aria-hidden>
            *
          </span>
        )}
      </label>
      {cloneElement(children, {
        id,
        "aria-describedby": describedBy || undefined,
        "aria-invalid": error ? true : undefined,
        "aria-required": required || undefined,
      })}
      {help && (
        <p id={helpId} className="text-caption text-fg-muted">
          {help}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
