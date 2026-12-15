import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { SkillSummary } from "../types";
import { SkillPromptInput, type MentionScope } from "./SkillPromptInput";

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

function Harness({ onKeyDown, mentionScope }: { onKeyDown: (e: unknown) => void; mentionScope?: MentionScope }) {
  const [value, setValue] = useState("");
  const [skill, setSkill] = useState<SkillSummary | null>(null);
  return (
    <SkillPromptInput
      value={value}
      onValueChange={setValue}
      skill={skill}
      onSkillChange={setSkill}
      onKeyDown={onKeyDown}
      mentionScope={mentionScope}
    />
  );
}

const enterCalls = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.filter(([e]) => (e as { key: string }).key === "Enter").length;

function setup(mentionScope?: MentionScope) {
  const onKeyDown = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <Harness onKeyDown={onKeyDown} mentionScope={mentionScope} />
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
  // jsdom has no scrollIntoView; the menu keeps the active option visible with it.
  Element.prototype.scrollIntoView ??= () => {};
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

describe("SkillPromptInput @ mentions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers @frontdoor first, then files of the run, and inserts the pick", async () => {
    const files = vi.spyOn(api, "mentionFiles").mockResolvedValue({
      root: "/repo",
      files: [
        { path: "src", kind: "dir" },
        { path: "src/main.rs", kind: "file" },
      ],
    });
    const { user } = setup({ runId: "run-1" });
    const box = await screen.findByRole("combobox");
    await user.click(box);
    await user.type(box, "see @");
    const options = await screen.findAllByRole("option");
    expect(options[0]).toHaveTextContent("frontdoor");
    expect(await screen.findByText("main.rs")).toBeInTheDocument();
    expect(files).toHaveBeenCalledWith({ run_id: "run-1", project_id: null }, "", expect.anything());

    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(box).toHaveValue("see @src/main.rs ");
  });

  it("a file query highlights the first file, not the pinned @frontdoor", async () => {
    vi.spyOn(api, "mentionFiles").mockResolvedValue({ root: "/repo", files: [{ path: "README.md", kind: "file" }] });
    const { user } = setup({ projectId: "p1" });
    const box = await screen.findByRole("combobox");
    await user.click(box);
    await user.type(box, "@READ");
    await waitFor(() => expect(screen.getAllByRole("option").map((o) => o.textContent)).toContain("README.md"));
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("frontdoor");
    await user.keyboard("{Enter}");
    expect(box).toHaveValue("@README.md ");
  });

  it("without a folder offers only @frontdoor; Enter inserts it", async () => {
    const files = vi.spyOn(api, "mentionFiles").mockClear();
    const { user } = setup({});
    const box = await screen.findByRole("combobox");
    await user.click(box);
    await user.type(box, "@fr");
    expect(await screen.findAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(box).toHaveValue("@frontdoor ");
    expect(files).not.toHaveBeenCalled();
  });

  it("stays off without a mention scope", async () => {
    const { user } = setup();
    const box = await screen.findByRole("combobox");
    await user.click(box);
    await user.type(box, "@");
    expect(screen.queryByRole("listbox", { name: "Mentions" })).toBeNull();
  });
});
