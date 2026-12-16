import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QRModal } from "./ReferralPage";
import { useToastStore } from "../store/toastStore";

afterEach(cleanup);

describe("QRModal (#839)", () => {
  const referralLink = "https://chesster.izuaba.xyz/?ref=REF123456";

  beforeEach(() => {
    useToastStore.setState({ toasts: [] });
  });

  it("renders a scannable SVG QR code inside a white quiet-zone container", async () => {
    render(<QRModal isOpen={true} onClose={vi.fn()} referralLink={referralLink} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");

    const svg = screen.getByTestId("qr-code-svg");
    expect(svg.tagName.toLowerCase()).toBe("svg");
    expect(svg.querySelectorAll("rect").length).toBeGreaterThan(20);
    expect(svg.parentElement).toHaveClass("bg-white");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /download png/i })).toBeEnabled();
    });
  });

  it("dismisses when pressing Escape", () => {
    const onClose = vi.fn();
    render(<QRModal isOpen={true} onClose={onClose} referralLink={referralLink} />);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("copies referral link and dispatches a toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<QRModal isOpen={true} onClose={vi.fn()} referralLink={referralLink} />);
    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(referralLink);
      expect(useToastStore.getState().toasts.some((t) => t.type === "success")).toBe(true);
    });
  });
});
