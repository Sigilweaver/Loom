import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import {
  DeliveryLog,
  WebhookForm,
  deliveryOutcome,
  formProblem,
  generateSecret,
} from "./WebhookSettings";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  getWebhook: vi.fn(),
  saveWebhook: vi.fn(),
  testWebhook: vi.fn(),
  listWebhookDeliveries: vi.fn(),
}));

const GLOBAL = { kind: "global" } as const;

function settings(
  overrides: Partial<api.WebhookSettings> = {},
): api.WebhookSettings {
  return {
    enabled: false,
    url: null,
    has_secret: false,
    can_manage: true,
    updated_by: null,
    updated_at: null,
    ...overrides,
  };
}

function delivery(
  overrides: Partial<api.WebhookDelivery> = {},
): api.WebhookDelivery {
  return {
    id: 1,
    scope: "global",
    schedule_id: null,
    execution_id: null,
    event: "webhook.test",
    target: "https://hooks.example.com/loom",
    status: "delivered",
    http_status: 204,
    error: null,
    attempts: 1,
    duration_ms: 40,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("form helpers", () => {
  it("checks the form before saving", () => {
    expect(formProblem(true, "", "")).toMatch(/Enter a webhook URL/);
    expect(formProblem(false, "ftp://x", "")).toMatch(/https:\/\//);
    expect(formProblem(false, "https://x", "short")).toMatch(/at least 16/);
    expect(formProblem(true, "https://hooks.example.com", "")).toBeNull();
    expect(formProblem(false, "", "")).toBeNull();
  });

  it("generates a 64 character hex secret", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(generateSecret()).not.toBe(secret);
  });

  it("describes a delivery outcome", () => {
    expect(deliveryOutcome(delivery())).toBe("Delivered (HTTP 204)");
    expect(
      deliveryOutcome(delivery({ status: "blocked", http_status: null })),
    ).toBe("Blocked");
  });
});

describe("WebhookForm", () => {
  it("starts off and saves a new webhook with a secret", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(settings());
    vi.mocked(api.saveWebhook).mockResolvedValue(
      settings({
        enabled: true,
        url: "https://hooks.example.com/loom",
        has_secret: true,
        updated_at: "2026-12-12T10:00:00Z",
      }),
    );
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    const toggle = await screen.findByRole("checkbox", {
      name: /Send a webhook when a run fails/,
    });
    expect(toggle).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Send test" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    await userEvent.click(toggle);
    await userEvent.type(
      screen.getByLabelText("Webhook URL"),
      "https://hooks.example.com/loom",
    );
    await userEvent.type(
      screen.getByLabelText(/Signing secret/),
      "0123456789abcdef0123",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(api.saveWebhook).toHaveBeenCalledWith(GLOBAL, {
        enabled: true,
        url: "https://hooks.example.com/loom",
        secret: "0123456789abcdef0123",
        clear_secret: false,
      }),
    );
    expect(
      await screen.findByText("Webhook settings saved."),
    ).toBeInTheDocument();
  });

  it("refuses to turn on without a URL", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(settings());
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    await userEvent.click(
      await screen.findByRole("checkbox", { name: /Send a webhook/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      screen.getByText(/Enter a webhook URL before turning/),
    ).toBeInTheDocument();
    expect(api.saveWebhook).not.toHaveBeenCalled();
  });

  it("shows the Hub's reason when saving is refused", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(settings());
    vi.mocked(api.saveWebhook).mockRejectedValue(
      new api.ApiError(
        400,
        "Webhooks must not target private or internal networks.",
        "Bad Request",
      ),
    );
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    await userEvent.type(
      await screen.findByLabelText("Webhook URL"),
      "http://10.0.0.1/",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("The webhook was not saved"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/private or internal networks/),
    ).toBeInTheDocument();
  });

  it("keeps or removes an existing secret", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(
      settings({
        url: "https://hooks.example.com/loom",
        has_secret: true,
        updated_at: "2026-12-12T10:00:00Z",
      }),
    );
    vi.mocked(api.saveWebhook).mockResolvedValue(
      settings({ url: "https://hooks.example.com/loom" }),
    );
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    expect(await screen.findByText(/A secret is set/)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Remove the current secret" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.saveWebhook).toHaveBeenCalledWith(GLOBAL, {
        enabled: false,
        url: "https://hooks.example.com/loom",
        secret: null,
        clear_secret: true,
      }),
    );
  });

  it("generates a secret and shows it once", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(settings());
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Generate a secret" }),
    );
    const input = screen.getByLabelText(/Signing secret/);
    expect(input).toHaveAttribute("type", "text");
    expect((input as HTMLInputElement).value).toMatch(/^[0-9a-f]{64}$/);
    expect(screen.getByText(/Copy this secret now/)).toBeInTheDocument();
  });

  it("sends a test to the saved URL and shows the result", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(
      settings({ url: "https://hooks.example.com/loom" }),
    );
    vi.mocked(api.testWebhook).mockResolvedValue(
      delivery({
        status: "failed",
        http_status: 500,
        error: "The target answered HTTP 500.",
      }),
    );
    renderWithProviders(<WebhookForm scope={GLOBAL} />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Send test" }),
    );
    expect(
      await screen.findByText("Test: Failed (HTTP 500)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The target answered HTTP 500."),
    ).toBeInTheDocument();
    expect(api.testWebhook).toHaveBeenCalledWith(GLOBAL);
  });

  it("is read-only for someone who cannot manage it", async () => {
    vi.mocked(api.getWebhook).mockResolvedValue(
      settings({
        enabled: true,
        url: "https://hooks.example.com/s",
        can_manage: false,
        has_secret: true,
      }),
    );
    renderWithProviders(
      <WebhookForm scope={{ kind: "schedule", scheduleId: "s1" }} />,
    );

    expect(
      await screen.findByText(/Only the person who manages this webhook/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Webhook URL")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Save" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Signing secret/)).not.toBeInTheDocument();
  });

  it("shows a load error with a retry", async () => {
    vi.mocked(api.getWebhook).mockRejectedValue(
      new api.ApiError(500, "down", "down"),
    );
    renderWithProviders(<WebhookForm scope={GLOBAL} />);
    expect(
      await screen.findByText("Could not load the webhook settings"),
    ).toBeInTheDocument();
  });
});

describe("DeliveryLog", () => {
  it("lists deliveries with their outcome", async () => {
    vi.mocked(api.listWebhookDeliveries).mockResolvedValue({
      deliveries: [
        delivery({
          id: 2,
          event: "execution.failed",
          scope: "schedule",
          status: "blocked",
          http_status: null,
          error: "resolves to a private address",
        }),
        delivery({ id: 1 }),
      ],
    });
    renderWithProviders(<DeliveryLog scope={GLOBAL} showScope />);

    const table = await screen.findByRole("table", {
      name: "Recent deliveries",
    });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText("Run failed")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Blocked")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Schedule")).toBeInTheDocument();
    expect(
      within(rows[2]!).getByText("Delivered (HTTP 204)"),
    ).toBeInTheDocument();
  });

  it("has an empty state", async () => {
    vi.mocked(api.listWebhookDeliveries).mockResolvedValue({ deliveries: [] });
    renderWithProviders(<DeliveryLog scope={GLOBAL} />);
    expect(await screen.findByText("No deliveries yet")).toBeInTheDocument();
  });
});
