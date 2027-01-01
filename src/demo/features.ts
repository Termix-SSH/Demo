import type { ResourceKey } from "i18next";
import type { FrontendModule } from "@/app-api";
import type { PluginSummary } from "@/api/plugins-api";
import "@/features";
import { featureStrings } from "@/i18n/i18n";
import { configurePluginLoader } from "@/plugin-host/loader";
import { importFeatureFrontend } from "@/registry/feature-frontends";
import { DEMO_PLUGIN_ID } from "./backend/routes/plugins";
import demoStrings from "./demo-plugin/locales/en.json";

/**
 * Core runs its built-in features in the page. The demo's own small plugin
 * (login hint, reset button) is added the same way.
 */
export function configureDemoFeatures(): void {
  configurePluginLoader({
    async importFrontend(summary: PluginSummary): Promise<FrontendModule> {
      if (summary.id === DEMO_PLUGIN_ID) return import("./demo-plugin/index");
      return importFeatureFrontend(summary.id);
    },
    async loadLocale(
      summary: PluginSummary,
      file: string,
    ): Promise<ResourceKey | null> {
      if (summary.id === DEMO_PLUGIN_ID) {
        return file === "en" ? (demoStrings as ResourceKey) : null;
      }
      return featureStrings(summary.id, file);
    },
  });
}
