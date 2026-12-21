import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { UserPreference } from "@TenshiJS/entity/UserPreference";
import PreferenceRoutes from "@TenshiJS/builtin/preferences/routers/PreferenceRoutes";
import FeatureFlagRoutes from "@TenshiJS/builtin/preferences/routers/FeatureFlagRoutes";
import { preferencePrivacyHandler } from "@TenshiJS/builtin/preferences/privacy/PreferencePrivacy";

/** Module preferences: the settings of each user (GET/PUT /me/preferences) and the feature flags (GET /features; GET /features/flags for the super admin). */
export const preferencesModule = defineModule({
    name: "preferences",
    version: "2.0.0",
    description: "The preferences of each user and the feature flags",
    enabledByDefault: true,
    routes: () => [new PreferenceRoutes(), new FeatureFlagRoutes()],
    entities: [UserPreference],
    migrations: [coreModuleMigrationsDir("preferences")],
    privacy: [preferencePrivacyHandler],
});
