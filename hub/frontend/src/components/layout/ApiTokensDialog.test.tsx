import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { ApiTokensDialog } from "./ApiTokensDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  listApiTokens: vi.fn(),
  createApiToken: vi.fn(),
  revokeApiToken: vi.fn(),
}));

function token(id: string, name: string, scope: "read" | "write"): api.ApiToken {
  return {
    id,
    name,
    prefix: "lhub_abcdefg",
    scope,
    created_at: "2026-12-01T10:00:00Z",
    expires_at: "2099-01-01T00:00:00Z",
    last_used_at: null,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("ApiTokensDialog", () => {
  it("lists tokens with their access and never shows a secret", async () => {
    vi.mocked(api.listApiTokens).mockResolvedValue([token("a", "nightly export", "read")]);
    renderWithProviders(<ApiTokensDialog onClose={() => {}} />);

    expect(await screen.findByText("nightly export")).toBeInTheDocument();
    expect(screen.getAllByText("Read only").length).toBeGreaterThan(0);
    expect(screen.getByText("lhub_abcdefg...")).toBeInTheDocument();
    expect(screen.queryByTestId("new-token")).not.toBeInTheDocument();
  });

  it("creates a token, shows it once, and sends the chosen access and lifetime", async () => {
    vi.mocked(api.listApiTokens).mockResolvedValue([]);
    vi.mocked(api.createApiToken).mockResolvedValue({
      ...token("b", "ci", "write"),
      token: "lhub_secret-value",
    });
    renderWithProviders(<ApiTokensDialog onClose={() => {}} />);

    expect(await screen.findByText("You have no API tokens.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Name/), "ci");
    await userEvent.selectOptions(screen.getByLabelText("Access"), "write");
    await userEvent.selectOptions(screen.getByLabelText("Expires after"), "30");
    await userEvent.click(screen.getByRole("button", { name: "Create token" }));

    expect(api.createApiToken).toHaveBeenCalledWith({ name: "ci", scope: "write", expires_in_days: 30 });
    expect(await screen.findByTestId("new-token")).toHaveTextContent("lhub_secret-value");
    expect(screen.getByText("ci")).toBeInTheDocument();
  });

  it("revokes a token and hides the just-created secret with it", async () => {
    vi.mocked(api.listApiTokens).mockResolvedValue([]);
    vi.mocked(api.createApiToken).mockResolvedValue({
      ...token("b", "ci", "write"),
      token: "lhub_secret-value",
    });
    vi.mocked(api.revokeApiToken).mockResolvedValue(undefined);
    renderWithProviders(<ApiTokensDialog onClose={() => {}} />);

    await screen.findByText("You have no API tokens.");
    await userEvent.type(screen.getByLabelText(/Name/), "ci");
    await userEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByTestId("new-token");

    await userEvent.click(screen.getByRole("button", { name: "Revoke ci" }));
    expect(api.revokeApiToken).toHaveBeenCalledWith("b");
    await waitFor(() => expect(screen.queryByTestId("new-token")).not.toBeInTheDocument());
    expect(screen.getByText("You have no API tokens.")).toBeInTheDocument();
  });

  it("shows why creation failed", async () => {
    vi.mocked(api.listApiTokens).mockResolvedValue([]);
    vi.mocked(api.createApiToken).mockRejectedValue(new Error("You already have 50 API tokens."));
    renderWithProviders(<ApiTokensDialog onClose={() => {}} />);

    await screen.findByText("You have no API tokens.");
    await userEvent.type(screen.getByLabelText(/Name/), "ci");
    await userEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText(/You already have 50 API tokens/)).toBeInTheDocument();
  });
});
