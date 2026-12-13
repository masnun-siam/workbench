import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NumberInput } from "./NumberInput";

function Controlled({ onChange, decimal }: { onChange: (n: number | null) => void; decimal?: boolean }) {
  const [v, setV] = useState<number | null>(10);
  return (
    <NumberInput
      label="Timeout"
      unit="min"
      value={v}
      min={1}
      max={60}
      decimal={decimal}
      onChange={(n) => {
        setV(n);
        onChange(n);
      }}
    />
  );
}

describe("NumberInput", () => {
  it("is a labelled text input with a numeric keyboard and the unit after it", () => {
    render(<Controlled onChange={vi.fn()} />);
    const input = screen.getByLabelText("Timeout");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByText("min")).toBeVisible();
    expect(input).toHaveAccessibleDescription("min");
  });

  it("ignores non-numeric input", () => {
    render(<Controlled onChange={vi.fn()} />);
    const input = screen.getByLabelText("Timeout");
    fireEvent.change(input, { target: { value: "12a" } });
    expect(input).toHaveValue("10");
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(input).toHaveValue("10");
  });

  it("clamps to min and max on blur", () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    const input = screen.getByLabelText("Timeout");
    fireEvent.change(input, { target: { value: "99" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("60");
    expect(onChange).toHaveBeenLastCalledWith(60);
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("1");
    expect(onChange).toHaveBeenLastCalledWith(1);
  });

  it("decimal mode accepts a decimal point", () => {
    render(<Controlled onChange={vi.fn()} decimal />);
    const input = screen.getByLabelText("Timeout");
    expect(input).toHaveAttribute("inputmode", "decimal");
    fireEvent.change(input, { target: { value: "2.5" } });
    expect(input).toHaveValue("2.5");
  });
});
