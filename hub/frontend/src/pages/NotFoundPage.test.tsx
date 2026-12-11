import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { NotFoundPage } from "./NotFoundPage";

describe("NotFoundPage", () => {
  it("names the missing address and links back to the start", () => {
    render(
      <MemoryRouter initialEntries={["/no-such-page"]}>
        <Routes>
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("Page not found")).toBeInTheDocument();
    expect(screen.getByText(/\/no-such-page/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the start page" }),
    ).toHaveAttribute("href", "/");
  });
});
