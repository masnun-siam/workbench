import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrontdoorBubble } from "./FrontdoorBubble";
import { Dialog } from "./ui/Dialog";

// The real chat streams from the server; the stub lets a test flip the busy state.
let setChatBusy: ((b: boolean) => void) | null = null;
vi.mock("./FrontdoorChat", () => ({
  FrontdoorChat: ({ onBusyChange }: { onBusyChange?: (b: boolean) => void }) => {
    setChatBusy = (b) => onBusyChange?.(b);
    return <textarea aria-label="Message" />;
  },
}));
vi.mock("../api", () => ({ api: { frontdoorListChats: async () => [] } }));

function Harness({ modal = false }: { modal?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <QueryClientProvider client={new QueryClient()}>
      <div className="relative">
        <button type="button">Page button</button>
        <FrontdoorBubble
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
          chatId={null}
          onChatId={() => {}}
          engine="hermes"
          onEngine={() => {}}
          model="sonnet"
          onModel={() => {}}
          getContext={() => ({})}
          onLink={() => false}
          onOpenInAsk={() => setOpen(false)}
        />
      </div>
      <Dialog open={modal} onClose={() => {}} label="Some modal" />
    </QueryClientProvider>
  );
}

const bubble = () => document.querySelector<HTMLButtonElement>("[data-frontdoor-bubble]");
const panel = () => document.querySelector<HTMLElement>("[data-frontdoor-panel]");

beforeEach(() => {
  window.history.replaceState(null, "", "/?tab=home");
  setChatBusy = null;
});
afterEach(() => vi.clearAllMocks());

describe("FrontdoorBubble", () => {
  it("opens a non-modal panel and closes it from the bubble", async () => {
    render(<Harness />);
    expect(panel()).toBeNull();
    fireEvent.click(bubble()!);
    expect(await screen.findByLabelText("Message")).toBeInTheDocument();
    expect(panel()).toHaveAttribute("aria-modal", "false");
    // The page stays usable: nothing behind the panel is inert.
    expect(screen.getByText("Page button").closest("[inert]")).toBeNull();
    fireEvent.click(bubble()!);
    expect(panel()).not.toBeVisible();
  });

  it("Escape inside the panel collapses it but keeps the chat mounted", async () => {
    render(<Harness />);
    fireEvent.click(bubble()!);
    const input = await screen.findByLabelText("Message");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(panel()).not.toBeVisible();
    expect(screen.getByLabelText("Message", { selector: "textarea" })).toBeInTheDocument();
  });

  it("rings while a reply streams and shows an unread dot when it lands collapsed", async () => {
    render(<Harness />);
    fireEvent.click(bubble()!);
    await screen.findByLabelText("Message");
    fireEvent.click(bubble()!);
    act(() => setChatBusy!(true));
    expect(document.querySelector("[data-frontdoor-busy]")).not.toBeNull();
    act(() => setChatBusy!(false));
    expect(document.querySelector("[data-frontdoor-busy]")).toBeNull();
    expect(document.querySelector("[data-frontdoor-unread]")).not.toBeNull();
    expect(bubble()).toHaveAccessibleName("Ask Workbench: new reply");
    fireEvent.click(bubble()!);
    expect(document.querySelector("[data-frontdoor-unread]")).toBeNull();
  });

  it("hides the bubble while a modal is open", () => {
    const { rerender } = render(<Harness modal />);
    expect(bubble()).toBeNull();
    rerender(<Harness />);
    expect(bubble()).not.toBeNull();
  });

  it("hides the bubble on the Ask tab", () => {
    window.history.replaceState(null, "", "/?tab=ask");
    render(<Harness />);
    expect(bubble()).toBeNull();
  });
});
