import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useAuthStore } from "@state/authStore";
import * as api from "@api";
import { renderWithProviders } from "../test/render";
import { COOKIE_REJECTED_MESSAGE, LoginPage } from "./LoginPage";

vi.mock("@api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@api")>()),
  getAuthStatus: vi.fn(),
  getOidcConfig: vi.fn(),
  login: vi.fn(),
  register: vi.fn(),
  readCsrfToken: vi.fn(),
}));

const cookieLogin = {
  access_token: null,
  token_type: "cookie",
  user: { id: "1", username: "ada", role: "user", created_at: "2026-01-01T00:00:00Z" },
};

const status = (initialized: boolean) => ({
  initialized,
  registration_open: !initialized,
});

beforeEach(() => {
  vi.resetAllMocks();
  useAuthStore.getState().clearAuth();
  // The Hub set its session and CSRF cookies.
  vi.mocked(api.readCsrfToken).mockReturnValue("csrf-abc");
  vi.mocked(api.getOidcConfig).mockResolvedValue({ enabled: false, label: "Sign in with SSO" });
});

describe("LoginPage", () => {
  it("signs in and stores the session", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    vi.mocked(api.login).mockResolvedValue(cookieLogin);
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Username"), "ada");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(api.login).toHaveBeenCalledWith({ username: "ada", password: "hunter2hunter2" });
    expect(useAuthStore.getState().user?.username).toBe("ada");
  });

  it("explains a rejected session cookie instead of pretending to be signed in", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    vi.mocked(api.login).mockResolvedValue(cookieLogin);
    vi.mocked(api.readCsrfToken).mockReturnValue(null);
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Username"), "ada");
    await userEvent.type(screen.getByLabelText("Password"), "hunter2hunter2");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText(COOKIE_REJECTED_MESSAGE)).toBeInTheDocument();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it("shows the server's message when sign-in fails", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    vi.mocked(api.login).mockRejectedValue(new api.ApiError(401, "Invalid credentials"));
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Username"), "ada");
    await userEvent.type(screen.getByLabelText("Password"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Invalid credentials")).toBeInTheDocument();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it("shows validation errors next to the field they belong to", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    vi.mocked(api.login).mockRejectedValue(
      new api.ApiError(422, "username: too short", null, { username: "too short" })
    );
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Username"), "abc");
    await userEvent.type(screen.getByLabelText("Password"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("too short")).toBeInTheDocument();
  });

  it("offers owner setup on a fresh instance and checks the passwords match", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(false));
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Setup token"), "token-from-log");
    await userEvent.type(screen.getByLabelText("Username"), "owner");
    await userEvent.type(screen.getByLabelText("Password"), "longenough1");
    await userEvent.type(screen.getByLabelText("Confirm password"), "different123");
    await userEvent.click(screen.getByRole("button", { name: "Create owner account" }));

    expect(await screen.findByText("Passwords do not match")).toBeInTheDocument();
    expect(api.register).not.toHaveBeenCalled();
  });

  it("creates the owner with the setup token from the Hub log", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(false));
    vi.mocked(api.register).mockResolvedValue({
      ...cookieLogin,
      user: { ...cookieLogin.user, username: "owner", role: "owner" },
    });
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Setup token"), " token-from-log ");
    await userEvent.type(screen.getByLabelText("Username"), "owner");
    await userEvent.type(screen.getByLabelText("Password"), "longenough1");
    await userEvent.type(screen.getByLabelText("Confirm password"), "longenough1");
    await userEvent.click(screen.getByRole("button", { name: "Create owner account" }));

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(api.register).toHaveBeenCalledWith({
      username: "owner",
      password: "longenough1",
      setup_token: "token-from-log",
    });
  });

  it("shows why the Hub refused the setup token", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(false));
    vi.mocked(api.register).mockRejectedValue(
      new api.ApiError(403, "Creating the Owner account needs this Hub's setup token.")
    );
    renderWithProviders(<LoginPage />, { route: "/login" });

    await userEvent.type(await screen.findByLabelText("Setup token"), "wrong");
    await userEvent.type(screen.getByLabelText("Username"), "owner");
    await userEvent.type(screen.getByLabelText("Password"), "longenough1");
    await userEvent.type(screen.getByLabelText("Confirm password"), "longenough1");
    await userEvent.click(screen.getByRole("button", { name: "Create owner account" }));

    expect(await screen.findByText(/needs this Hub's setup token/)).toBeInTheDocument();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it("does not ask for a setup token to sign in", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    renderWithProviders(<LoginPage />, { route: "/login" });

    await screen.findByRole("button", { name: "Sign in" });
    expect(screen.queryByLabelText("Setup token")).not.toBeInTheDocument();
  });

  it("explains an expired session", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    useAuthStore.setState({ sessionExpired: true, isLoading: false });
    renderWithProviders(<LoginPage />, { route: "/login" });

    expect(await screen.findByText(/session has expired/i)).toBeInTheDocument();
  });

  it("falls back to sign-in when the status check fails", async () => {
    vi.mocked(api.getAuthStatus).mockRejectedValue(new api.ApiError(0, "offline"));
    renderWithProviders(<LoginPage />, { route: "/login" });

    expect(await screen.findByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("offers single sign-on when the Hub has it", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    vi.mocked(api.getOidcConfig).mockResolvedValue({ enabled: true, label: "Sign in with Acme" });
    renderWithProviders(<LoginPage />, { route: "/login" });

    const link = await screen.findByRole("link", { name: "Sign in with Acme" });
    expect(link).toHaveAttribute("href", "/api/v1/auth/oidc/login");
  });

  it("does not offer single sign-on during first-run setup", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(false));
    vi.mocked(api.getOidcConfig).mockResolvedValue({ enabled: true, label: "Sign in with SSO" });
    renderWithProviders(<LoginPage />, { route: "/login" });

    await screen.findByText("Initial setup");
    expect(screen.queryByRole("link", { name: "Sign in with SSO" })).not.toBeInTheDocument();
  });

  it("explains a single sign-on error", async () => {
    vi.mocked(api.getAuthStatus).mockResolvedValue(status(true));
    renderWithProviders(<LoginPage />, { route: "/login?sso_error=username_taken" });

    expect(
      await screen.findByText(/already exists and is not linked to single sign-on/)
    ).toBeInTheDocument();
  });
});
