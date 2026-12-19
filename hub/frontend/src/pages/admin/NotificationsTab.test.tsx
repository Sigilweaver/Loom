import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import * as api from "@api";
import { useAuthStore, type UserRole } from "@state/authStore";
import { renderWithProviders } from "../../test/render";
import { NotificationsTab } from "./NotificationsTab";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  getWebhook: vi.fn(),
  listWebhookDeliveries: vi.fn(),
}));

function signInAs(role: UserRole) {
  useAuthStore.getState().setAuth({ id: "me", username: "me", role });
}

beforeEach(() => {
  vi.resetAllMocks();
  useAuthStore.getState().clearAuth();
});

describe("NotificationsTab", () => {
  it("shows the Hub-wide webhook and the delivery log to admins", async () => {
    signInAs("admin");
    vi.mocked(api.getWebhook).mockResolvedValue({
      enabled: false,
      url: null,
      has_secret: false,
      can_manage: true,
      updated_by: null,
      updated_at: null,
    });
    vi.mocked(api.listWebhookDeliveries).mockResolvedValue({ deliveries: [] });
    renderWithProviders(<NotificationsTab />);

    expect(
      await screen.findByRole("checkbox", { name: /Send a webhook/ }),
    ).not.toBeChecked();
    expect(await screen.findByText("No deliveries yet")).toBeInTheDocument();
    expect(api.getWebhook).toHaveBeenCalledWith({ kind: "global" });
  });

  it("does not load webhook settings for auditors", async () => {
    signInAs("auditor");
    renderWithProviders(<NotificationsTab />);
    expect(screen.getByText(/Only admins and owners/)).toBeInTheDocument();
    expect(api.getWebhook).not.toHaveBeenCalled();
  });
});
