import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { createTestTeamHubRuntime } from "@/test/teamhub-test-runtime";
import { TeamHubRuntimeProvider } from "@/features/teamhub/teamhub-runtime";

import { ConnectComputerPage } from "./connect-computer-page";
import { useCliInstallAvailable } from "./desktop-computer";

function HookProbe() {
  return <output>{String(useCliInstallAvailable())}</output>;
}

describe("useCliInstallAvailable", () => {
  it("stays false: this release serves no downloadable CLI Computer release", () => {
    render(<HookProbe />);
    expect(screen.getByText("false")).toBeVisible();
  });

  it("turns a valid connect request away instead of offering CLI enrollment", async () => {
    const runtime = createTestTeamHubRuntime();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const query = new URLSearchParams({
      code_challenge: "a".repeat(43),
      display_name: "Alice's Mac",
      redirect_uri: "http://127.0.0.1:45123/callback",
      state: "s".repeat(43),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TeamHubRuntimeProvider runtime={runtime}>
          <MemoryRouter initialEntries={[`/connect-computer?${query}`]}>
            <ConnectComputerPage navigateToCallback={() => {}} />
          </MemoryRouter>
        </TeamHubRuntimeProvider>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText("Connection request is invalid"),
    ).toBeVisible();
    expect(screen.queryByText("Connect Alice's Mac")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect computer" }),
    ).toBeNull();
  });
});
