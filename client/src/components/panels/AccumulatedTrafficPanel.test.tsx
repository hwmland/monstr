import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fetchIntervalTransfers } from "../../services/apiClient";
import usePanelVisibilityStore from "../../store/usePanelVisibility";
import AccumulatedTrafficPanel, {
  formatAxisLabel,
  formatTooltipLabel,
  LONG_RANGE_OPTIONS,
  RANGE_MAP,
  RANGE_VALUES,
} from "./AccumulatedTrafficPanel";

vi.mock("../../services/apiClient", () => ({
  fetchIntervalTransfers: vi.fn(),
}));

beforeEach(() => {
  window.localStorage.clear();
  usePanelVisibilityStore.setState((state) => ({
    panels: { ...state.panels, accumulatedTraffic: true },
  }));
  vi.mocked(fetchIntervalTransfers).mockResolvedValue({ buckets: [] });
});

describe("AccumulatedTrafficPanel yearly range", () => {
  it("selects the displayed long range when clicked from a short range", async () => {
    window.localStorage.setItem("monstr.panel.AccumulatedTraffic.range", "30h");
    const user = userEvent.setup();
    render(<AccumulatedTrafficPanel selectedNodes={["All"]} />);

    const comboButton = screen.getByRole("button", { name: "Select option" });
    const combo = comboButton.parentElement;
    expect(comboButton).toHaveTextContent("90d");
    expect(combo).not.toHaveClass("panel-controls-combo--active");

    await user.click(comboButton);

    expect(combo).toHaveClass("panel-controls-combo--active");
    expect(window.localStorage.getItem("monstr.panel.AccumulatedTraffic.range")).toBe("90d");
  });

  it("offers a 1 year range using weekly buckets", () => {
    expect(LONG_RANGE_OPTIONS).toContainEqual({ value: "1y", label: "1 year" });
    expect(RANGE_VALUES).toContain("1y");
    expect(RANGE_MAP["1y"]).toEqual({ intervalLength: "7d", numberOfIntervals: 53 });
  });

  it("shows the year in tooltips but not on the axis", () => {
    const value = new Date(2025, 9, 3, 12).toISOString();

    expect(formatAxisLabel(value, "1y", true)).toBe("03/10");
    expect(formatTooltipLabel(value, "1y", true)).toBe("03/10/2025");
  });

  it("preserves date labels for other long ranges", () => {
    const value = new Date(2025, 9, 3, 12).toISOString();

    expect(formatAxisLabel(value, "90d", true)).toBe("03/10");
    expect(formatTooltipLabel(value, "90d", true)).toBe("03/10");
  });
});
