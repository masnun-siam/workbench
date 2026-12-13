import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { SkillSummary } from "../types";
import { SkillPromptInput } from "./SkillPromptInput";

const SKILLS: SkillSummary[] = [
  {
    id: "blubird:implement-issue",
    name: "implement-issue",
    namespace: "blubird",
    command: "/blubird:implement-issue",
    description: "Implement one issue end to end. Then open a PR.",
    argument_hint: "<issue>",
    category: "Lifecycle",
    source_path: "/x",
  },
];

function Harness({ onKeyDown }: { onKeyDown: (e: unknown) => void }) {
  const [value, setValue] = useState("");
  const [skill, setSkill] = useState<SkillSummary | null>(null);
  return (
    <SkillPromptInput
      value={value}
      onValueChange={setValue}
      skill={skill}
      onSkillChange={setSkill}
      onKeyDown={onKeyDown}
    />
  );
}

const enterCalls = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.filter(([e]) => (e as { key: string }).key === "Enter").length;

function setup() {
  const onKeyDown = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Harness onKeyDown={onKeyDown} />
    </QueryClientProvider>,
  );
  return { onKeyDown, user: userEvent.setup() };
}

beforeEach(() => {
  // jsdom has no ResizeObserver; the skill chip measures itself with one.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(api, "listSkills").mockResolvedValue(SKILLS);
});

describe("SkillPromptInput", () => {
  it("has an accessible name on the combobox", async () => {
    setup();
    expect(await screen.findByRole("combobox", { name: "Prompt" })).toBeInTheDocument();
  });

  it("Enter with no match does nothing, and after Esc it reaches onKeyDown", async () => {
    const { onKeyDown, user } = setup();
    const box = await screen.findByRole("combobox");
    await screen.findByRole("combobox"); // skills load before the picker can open
    await user.click(box);
    await user.type(box, "/zzzq");
    expect(await screen.findByText("No skill matches — Esc to type plain text")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(enterCalls(onKeyDown)).toBe(0);

    await user.keyboard("{Escape}");
    await user.keyboard("{Enter}");
    expect(enterCalls(onKeyDown)).toBe(1);
  });

  it("Enter with a match picks the skill and does not reach onKeyDown", async () => {
    const { onKeyDown, user } = setup();
    const box = await screen.findByRole("combobox");
    await user.click(box);
    await user.type(box, "/impl");
    expect(await screen.findByRole("option")).toHaveTextContent("implement-issue");

    await user.keyboard("{Enter}");
    expect(enterCalls(onKeyDown)).toBe(0);
    expect(screen.queryByRole("option")).toBeNull();
    expect(screen.getByText("implement-issue")).toBeInTheDocument();
  });
});
