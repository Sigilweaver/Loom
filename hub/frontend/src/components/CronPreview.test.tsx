import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CronPreview } from "./CronPreview";

describe("CronPreview", () => {
  const now = new Date("2026-03-04T12:00:00Z");

  it("describes the schedule and lists five runs in the viewer's zone", () => {
    render(
      <CronPreview expression="0 9 * * 1-5" timeZone="America/New_York" now={now} viewerTimeZone="Europe/London" />
    );
    expect(screen.getByText(/At 9:00 AM on weekdays/)).toBeInTheDocument();
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]?.querySelector("time")?.getAttribute("dateTime")).toBe("2026-03-04T14:00:00.000Z");
  });

  it("explains an expression it cannot read", () => {
    render(<CronPreview expression="61 * * * *" timeZone="UTC" now={now} viewerTimeZone="UTC" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/minute 61/);
  });

  it("says when a schedule never runs", () => {
    render(<CronPreview expression="0 0 31 2 *" timeZone="UTC" now={now} viewerTimeZone="UTC" />);
    expect(screen.getByText(/no upcoming runs/)).toBeInTheDocument();
  });
});
