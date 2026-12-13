import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PrCheck, PrDetailResponse } from "../../types";
import { MergeDialog } from "./MergeDialog";

const fail = (n: number): PrCheck[] =>
  Array.from({ length: n }, (_, i) => ({ name: `f${i}`, status: "COMPLETED", conclusion: "FAILURE" }));
const pend = (n: number): PrCheck[] =>
  Array.from({ length: n }, (_, i) => ({ name: `p${i}`, status: "IN_PROGRESS" }));
const ok = (n: number): PrCheck[] =>
  Array.from({ length: n }, (_, i) => ({ name: `o${i}`, status: "COMPLETED", conclusion: "SUCCESS" }));

function detail(checks: PrCheck[]) {
  return {
    number: 6808,
    title: "Add thing",
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    headRefName: "feat/x",
    baseRefName: "main",
    statusCheckRollup: checks,
  } as unknown as PrDetailResponse["detail"];
}

function setup(checks: PrCheck[], onConfirm = vi.fn().mockResolvedValue(undefined), onCancel = vi.fn()) {
  render(<MergeDialog detail={detail(checks)} repo="o/r" warnings={[]} onCancel={onCancel} onConfirm={onConfirm} />);
  return { onConfirm, onCancel };
}

const confirmBtn = () => screen.getByRole("button", { name: /^(Confirm|Merging|Retry)/ });

describe("MergeDialog", () => {
  it("is a dialog without a tick when checks pass", () => {
    setup(ok(3));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Merge with/ })).toBeNull();
    expect(confirmBtn()).toBeEnabled();
  });

  it("needs the failing-checks tick before Confirm", () => {
    const { onConfirm } = setup([...fail(14), ...ok(2)]);
    expect(confirmBtn()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Merge with 14 failing checks" }));
    expect(confirmBtn()).toBeEnabled();
    fireEvent.click(confirmBtn());
    expect(onConfirm).toHaveBeenCalledWith("squash", true);
  });

  it("says pending for running checks", () => {
    setup(pend(2));
    expect(screen.getByRole("checkbox", { name: "Merge with 2 pending checks" })).toBeInTheDocument();
    expect(confirmBtn()).toBeDisabled();
  });

  it("disables Confirm after the first press so a double click sends one request", async () => {
    let release!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((r) => (release = r)));
    setup(ok(1), onConfirm);
    fireEvent.click(confirmBtn());
    fireEvent.click(confirmBtn());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirmBtn()).toBeDisabled();
    await act(async () => release());
  });

  it("Escape calls onCancel", () => {
    const { onCancel, onConfirm } = setup(ok(1));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows a server error in the dialog and stays open for another try", async () => {
    const onConfirm = vi.fn().mockRejectedValueOnce(new Error("Head moved")).mockResolvedValue(undefined);
    const { onCancel } = setup(ok(1), onConfirm);
    fireEvent.click(confirmBtn());
    expect(await screen.findByRole("alert")).toHaveTextContent("Head moved");
    expect(onCancel).not.toHaveBeenCalled();
    expect(confirmBtn()).toBeEnabled();
    fireEvent.click(confirmBtn());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
