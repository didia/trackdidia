import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import "../../i18n";
import { RestoreBackup } from "./RestoreBackup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

describe("RestoreBackup", () => {
  it("asks before restoring the chosen file and shows a refusal", async () => {
    const user = userEvent.setup();
    vi.mocked(open).mockResolvedValue("/tmp/backups/trackdidia-manual.db");
    vi.mocked(invoke).mockRejectedValue("La sauvegarde est endommagee.");

    render(<RestoreBackup disabled={false} />);
    await user.click(screen.getByRole("button", { name: "Restaurer une sauvegarde…" }));

    expect(invoke).not.toHaveBeenCalled();
    expect(screen.getByText(/trackdidia-manual\.db/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restaurer et redémarrer" }));

    expect(invoke).toHaveBeenCalledWith(
      "db_restore_backup",
      expect.objectContaining({ source: "/tmp/backups/trackdidia-manual.db" }),
    );
    expect(await screen.findByText("La sauvegarde est endommagee.")).toBeInTheDocument();
  });
});
