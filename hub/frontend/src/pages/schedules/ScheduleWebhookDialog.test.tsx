import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { ScheduleWebhookDialog } from "./ScheduleWebhookDialog";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  getWebhook: vi.fn(),
  listWebhookDeliveries: vi.fn(),
  deleteScheduleWebhook: vi.fn(),
}));

const schedule = {
  id: "s1",
  workflow_id: "wf",
  workflow_name: "Nightly",
  cron_expression: "0 2 * * *",
  timezone: "UTC",
  target_server_id: null,
  target_server_name: null,
  enabled: true,
  description: null,
  start_at: null,
  created_by: "ada",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: null,
  last_triggered_at: null,
  next_trigger_at: null,
} satisfies api.ScheduleResponse;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listWebhookDeliveries).mockResolvedValue({ deliveries: [] });
});

describe("ScheduleWebhookDialog", () => {
  it("loads the schedule's own webhook", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue({
      enabled: false,
      url: null,
      has_secret: false,
      can_manage: true,
      updated_by: null,
      updated_at: null,
    });
    renderWithProviders(
      <ScheduleWebhookDialog schedule={schedule} onClose={() => {}} />,
    );

    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/a run of Nightly from this schedule fails/),
    ).toBeInTheDocument();
    expect(await within(dialog).findByLabelText("Webhook URL")).toHaveValue("");
    expect(api.getWebhook).toHaveBeenCalledWith({
      kind: "schedule",
      scheduleId: "s1",
    });
    expect(api.listWebhookDeliveries).toHaveBeenCalledWith({
      kind: "schedule",
      scheduleId: "s1",
    });
    expect(
      within(dialog).queryByRole("button", { name: "Remove webhook" }),
    ).not.toBeInTheDocument();
  });

  it("removes a saved webhook after confirming", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue({
      enabled: true,
      url: "https://hooks.example.com/s",
      has_secret: false,
      can_manage: true,
      updated_by: "ada",
      updated_at: "2026-12-12T10:00:00Z",
    });
    vi.mocked(api.deleteScheduleWebhook).mockResolvedValue(undefined);
    renderWithProviders(
      <ScheduleWebhookDialog schedule={schedule} onClose={() => {}} />,
    );

    await userEvent.click(
      await screen.findByRole("button", { name: "Remove webhook" }),
    );
    const confirmDialog = await screen.findByRole("dialog", {
      name: "Remove this webhook?",
    });
    await userEvent.click(
      within(confirmDialog).getByRole("button", { name: "Remove webhook" }),
    );
    await waitFor(() =>
      expect(api.deleteScheduleWebhook).toHaveBeenCalledWith("s1"),
    );
  });
});
