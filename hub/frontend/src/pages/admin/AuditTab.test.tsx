import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as api from "@api";
import { renderWithProviders } from "../../test/render";
import { AuditTab } from "./AuditTab";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  listAuditEvents: vi.fn(),
  verifyAuditChain: vi.fn(),
}));

vi.mock("@utils/download", () => ({ saveBlob: vi.fn() }));
import { saveBlob } from "@utils/download";

function event(id: string, extra: Partial<api.AuditEventResponse> = {}): api.AuditEventResponse {
  return {
    id,
    timestamp: "2026-03-01T10:00:00Z",
    event_type: "user.login",
    actor_type: "user",
    actor_identity: `actor-${id}`,
    actor_id: null,
    auth_method: "password",
    client_ip: "10.0.0.1",
    user_agent: null,
    execution_id: null,
    workflow_id: null,
    schedule_id: null,
    server_id: null,
    details: { note: "a,b" },
    event_hash: "abc",
    previous_hash: null,
    ...extra,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listAuditEvents).mockResolvedValue({ events: [event("1")], total: 1 });
});

describe("AuditTab", () => {
  it("searches once the filters are applied", async () => {
    renderWithProviders(<AuditTab />);
    await screen.findByText("actor-1");

    await userEvent.type(screen.getByRole("searchbox", { name: "Search" }), "10.0.0.1");
    expect(api.listAuditEvents).not.toHaveBeenCalledWith(expect.objectContaining({ search: "10.0.0.1" }));
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(api.listAuditEvents).toHaveBeenCalledWith(expect.objectContaining({ search: "10.0.0.1", page: 1 }))
    );
  });

  it("sorts by a column", async () => {
    renderWithProviders(<AuditTab />);
    await screen.findByText("actor-1");

    await userEvent.click(screen.getByRole("button", { name: /actor/i }));
    await waitFor(() =>
      expect(api.listAuditEvents).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "actor_identity", order: "asc" })
      )
    );
  });

  it("exports events as JSON with their details", async () => {
    renderWithProviders(<AuditTab />);
    await screen.findByText("actor-1");

    await userEvent.click(screen.getByRole("button", { name: "Export audit events" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /JSON/ }));

    await waitFor(() => expect(saveBlob).toHaveBeenCalled());
    const [blob, filename] = vi.mocked(saveBlob).mock.calls[0] as [Blob, string];
    expect(filename).toMatch(/^audit-events-.*\.json$/);
    const rows = JSON.parse(await blob.text()) as api.AuditEventResponse[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.details).toEqual({ note: "a,b" });
    expect(api.listAuditEvents).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, page_size: 200 }));
  });
});
