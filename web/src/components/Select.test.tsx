import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Select from "./Select";
import SearchableSelect from "./SearchableSelect";
import { Dialog } from "./ui/Dialog";

function PlainSelect() {
  const [v, setV] = useState("a");
  return (
    <Select value={v} onChange={(e) => setV(e.target.value)} aria-label="Fruit">
      <option value="a">Apple</option>
      <option value="b">Banana</option>
    </Select>
  );
}

function PlainSearchable() {
  const [v, setV] = useState("a");
  return (
    <SearchableSelect
      value={v}
      onChange={setV}
      options={[
        { value: "a", label: "Apple" },
        { value: "b", label: "Banana" },
      ]}
    />
  );
}

const variants = [
  ["Select", PlainSelect],
  ["SearchableSelect", PlainSearchable],
] as const;

function InDialog({ Picker }: { Picker: () => React.ReactElement }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open dialog</button>
      <Dialog open={open} onClose={() => setOpen(false)} label="Settings">
        <Picker />
      </Dialog>
    </>
  );
}

const trigger = () => screen.getAllByRole("button").find((b) => b.getAttribute("aria-haspopup") === "listbox")!;

afterEach(() => vi.restoreAllMocks());

describe.each(variants)("%s", (_name, Picker) => {
  it("inside a Dialog: Escape closes the listbox first, keeps focus on its trigger, then closes the dialog", () => {
    render(<InDialog Picker={Picker} />);
    const opener = screen.getByText("Open dialog");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(trigger());
    const listbox = screen.getByRole("listbox");
    expect(listbox.closest("[inert]")).toBeNull();

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(trigger()).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("returns focus to the trigger after picking an option", () => {
    render(<Picker />);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("option", { name: /Banana/ }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveTextContent("Banana");
  });

  it("A-34: a mousedown whose target is not a Node throws nothing and keeps the listbox open", () => {
    const handlers: EventListener[] = [];
    const add = document.addEventListener.bind(document);
    vi.spyOn(document, "addEventListener").mockImplementation((type: string, h: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
      if (type === "mousedown" && typeof h === "function") handlers.push(h);
      add(type, h, o);
    });
    render(<Picker />);
    fireEvent.click(trigger());
    expect(handlers.length).toBeGreaterThan(0);
    const event = { target: window } as unknown as Event;
    expect(() => handlers.forEach((h) => h(event))).not.toThrow();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("an outside press still closes it", () => {
    render(<Picker />);
    fireEvent.click(trigger());
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
