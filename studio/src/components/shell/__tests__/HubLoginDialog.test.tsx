import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HubLoginDialog from "../HubLoginDialog";
import { clearHubClient, getHubClient, hasHubClient } from "../../../api/hub";
import { useSettingsStore } from "@state/settingsStore";
import { DEFAULT_SETTINGS } from "../../../types/settings";

const HUB = "https://hub.example";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("HubLoginDialog", () => {
  const fetchMock = vi.fn();
  const onClose = vi.fn();
  const onSuccess = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    clearHubClient();
    useSettingsStore.setState({
      ...DEFAULT_SETTINGS,
      executionMode: "hub",
      hub: { url: HUB, rememberLogin: false, sessionToken: null },
      hubTokenInSettings: false,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    onClose.mockReset();
    onSuccess.mockReset();
    clearHubClient();
  });

  function renderDialog() {
    render(<HubLoginDialog isOpen onClose={onClose} onSuccess={onSuccess} />);
  }

  it("signs in with a username and password", async () => {
    fetchMock.mockResolvedValue(
      json({ access_token: "sess", token_type: "bearer", user: { id: "u1", username: "ada", role: "user" } })
    );
    renderDialog();

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByRole("button", { name: "Login" }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${HUB}/api/v1/auth/login`);
    expect(useSettingsStore.getState().hub.sessionToken).toBe("sess");
  });

  it("signs in with an API token, checked against the Hub", async () => {
    fetchMock.mockResolvedValue(json({ id: "u1", username: "ada", role: "user", created_at: "" }));
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "API token" }));
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.getByText(/choose API tokens/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the Hub" })).toHaveAttribute("href", HUB);

    fireEvent.change(screen.getByLabelText("API token"), { target: { value: "lhub_secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Login" }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${HUB}/api/v1/auth/me`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer lhub_secret");
    expect(useSettingsStore.getState().hub.sessionToken).toBe("lhub_secret");
    expect(hasHubClient()).toBe(true);
    expect(getHubClient()).toBeDefined();
  });

  it("shows why a token was refused and stays signed out", async () => {
    fetchMock.mockResolvedValue(json({ detail: "Invalid or expired session" }, 401));
    renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "API token" }));
    fireEvent.change(screen.getByLabelText("API token"), { target: { value: "lhub_old" } });
    fireEvent.click(screen.getByRole("button", { name: "Login" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/expired or been revoked/);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(useSettingsStore.getState().hub.sessionToken).toBeNull();
    expect(hasHubClient()).toBe(false);
  });
});
