import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "@/App";

export function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  return user;
}

/** The folder name is in the title bar, so also wait for the listing to reach the grid. */
export async function findHeading(name: string) {
  const heading = await screen.findByRole("heading", { level: 1, name });
  await screen.findByRole("region", { name });
  return heading;
}
