import { fireEvent, render, screen } from "@testing-library/react";
import { defaultAppSettings } from "../domain/daily-entry";
import { WeeklySynthesisPanel } from "./WeeklySynthesisPanel";

describe("WeeklySynthesisPanel, prepared by the routine", () => {
  it("writes nothing and can still be asked", () => {
    const onRequestCoach = vi.fn();
    render(
      <WeeklySynthesisPanel
        result={null}
        loading={false}
        waiting
        settings={{ ...defaultAppSettings(), aiEnabled: true, aiApiKey: "secret" }}
        onRequestCoach={onRequestCoach}
        onRegenerate={vi.fn()}
        onRetryWith={vi.fn()}
        decisions={{} as never}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Demander au coach" }));
    expect(onRequestCoach).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Régénérer" })).toBeNull();
  });
});
