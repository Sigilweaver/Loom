import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { SessionsDialog } from "./SessionsDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  listOwnSessions: vi.fn(),
  revokeOwnSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
}));

const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

function session(id: string, userAgent: string, current: boolean): api.OwnSession {
  return {
    id,
    created_at: "2026-12-01T10:00:00Z",
    last_used_at: "2026-12-01T11:00:00Z",
    expires_at: "2026-12-31T10:00:00Z",
    user_agent: userAgent,
    ip_address: "192.0.2.10",
    current,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("SessionsDialog", () => {
  it("lists sessions and marks this device, with no sign-out button for it", async () => {
    vi.mocked(api.listOwnSessions).mockResolvedValue([
      session("a", FIREFOX, true),
      session("b", IPHONE, false),
    ]);
    renderWithProviders(<SessionsDialog onClose={() => {}} />);

    expect(await screen.findByText("Firefox on Linux")).toBeInTheDocument();
    expect(screen.getByText("This device")).toBeInTheDocument();
    expect(screen.getByText("Safari on iOS")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign out Firefox on Linux" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out Safari on iOS" })).toBeInTheDocument();
  });

  it("ends one other session and removes it from the list", async () => {
    vi.mocked(api.listOwnSessions).mockResolvedValue([
      session("a", FIREFOX, true),
      session("b", IPHONE, false),
    ]);
    vi.mocked(api.revokeOwnSession).mockResolvedValue(undefined);
    renderWithProviders(<SessionsDialog onClose={() => {}} />);

    await userEvent.click(await screen.findByRole("button", { name: "Sign out Safari on iOS" }));
    expect(api.revokeOwnSession).toHaveBeenCalledWith("b");
    await waitFor(() => expect(screen.queryByText("Safari on iOS")).not.toBeInTheDocument());
  });

  it("ends every other session, and the button is off when there are none", async () => {
    vi.mocked(api.listOwnSessions).mockResolvedValue([
      session("a", FIREFOX, true),
      session("b", IPHONE, false),
    ]);
    vi.mocked(api.revokeOtherSessions).mockResolvedValue(undefined);
    renderWithProviders(<SessionsDialog onClose={() => {}} />);

    const button = await screen.findByRole("button", { name: "Sign out other sessions" });
    await userEvent.click(button);
    expect(api.revokeOtherSessions).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByText("Safari on iOS")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Sign out other sessions" })).toBeDisabled();
  });

  it("offers a retry when the list cannot load", async () => {
    vi.mocked(api.listOwnSessions).mockRejectedValueOnce(new Error("down"));
    vi.mocked(api.listOwnSessions).mockResolvedValueOnce([session("a", FIREFOX, true)]);
    renderWithProviders(<SessionsDialog onClose={() => {}} />);

    expect(await screen.findByText("Could not load your sessions.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    expect(await screen.findByText("Firefox on Linux")).toBeInTheDocument();
  });
});
