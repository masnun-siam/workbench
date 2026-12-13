import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Field } from "./Field";

describe("Field", () => {
  it("binds the label, help and error to the control", () => {
    render(
      <Field label="Repo path" help="Absolute path" error="Path does not exist" required>
        <input />
      </Field>,
    );
    const input = screen.getByLabelText(/Repo path/);
    expect(input).toHaveAccessibleDescription("Absolute path Path does not exist");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-required", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Path does not exist");
    expect(screen.getByText("*")).toBeVisible();
  });

  it("without error: no aria-invalid and no alert; keeps a given id", () => {
    render(
      <Field label="Name">
        <input id="my-name" />
      </Field>,
    );
    const input = screen.getByLabelText("Name");
    expect(input).toHaveAttribute("id", "my-name");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-required");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
