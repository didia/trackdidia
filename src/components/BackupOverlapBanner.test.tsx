import { screen } from "@testing-library/react";
import { defaultAppSettings } from "../domain/settings";
import { renderWithApp } from "../test/test-utils";
import { BackupOverlapBanner } from "./BackupOverlapBanner";

const banner = (backupDestinationDir: string, syncGtdFolderDir: string) =>
  renderWithApp(
    <BackupOverlapBanner
      settings={{ ...defaultAppSettings(), backupDestinationDir, syncGtdFolderDir }}
    />,
  );

describe("SauvegardeOverlapBanner", () => {
  it.each([
    ["the same folder", "/Drive/GTD", "/Drive/GTD"],
    ["inside", "/Drive/GTD/backups", "/Drive/GTD"],
    ["around", "/Drive", "/Drive/GTD"],
  ])(
    "warns when the sauvegarde destination is %s the shared GTD folder",
    async (_label, backup, gtd) => {
      await banner(backup, gtd);
      expect(screen.getByRole("alert")).toHaveTextContent("Les sauvegardes sont arrêtées");
      expect(screen.getByRole("link", { name: "Ouvrir les paramètres" })).toHaveAttribute(
        "href",
        "/parametres?section=sauvegarde",
      );
    },
  );

  it("is absent for users without sync or with apart folders", async () => {
    const none = await banner("/Drive/Perso", "");
    expect(screen.queryByRole("alert")).toBeNull();
    none.unmount();
    await banner("/Drive/Perso", "/Drive/GTD");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
