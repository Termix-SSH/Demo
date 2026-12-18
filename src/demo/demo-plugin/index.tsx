import type { TermixApp } from "@/app-api";
import { resetDemo } from "../backend/store";
import { LoginHint, ResetSetting } from "./components";

/** The demo's own bits, added through the same app API the features use. */
export function activate(app: TermixApp): void {
  app.registerLoginMethod({
    id: "demo-hint",
    titleKey: "loginHint",
    placement: "inline",
    component: LoginHint,
  });
  app.registerSettingsComponent("reset", ResetSetting);
  app.registerPaletteEntry({
    id: "reset-demo",
    titleKey: "paletteReset",
    keywords: ["reset", "demo", "start over"],
    scope: "global",
    run: async (shell) => {
      const ok = await shell.confirm?.({
        title: app.t("resetConfirmTitle"),
        description: app.t("resetConfirmDescription"),
        confirmLabel: app.t("resetButton"),
      });
      if (ok) resetDemo();
    },
  });
}
