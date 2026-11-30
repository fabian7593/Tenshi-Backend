import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { Document } from "@TenshiJS/entity/Document";
import DocumentRoutes from "@TenshiJS/builtin/document/routers/DocumentRoutes";
import { documentPrivacyHandler } from "@TenshiJS/builtin/document/privacy/DocumentPrivacy";

/** Sample module document: the files the users upload (local folder or S3, FILE_STORAGE). */
export const documentModule = defineModule({
    name: "document",
    version: "2.0.0",
    description: "Files uploaded by the users",
    enabledByDefault: true,
    routes: () => [new DocumentRoutes()],
    entities: [Document],
    migrations: [coreModuleMigrationsDir("document")],
    privacy: [documentPrivacyHandler],
    permissions: [
        // The clients get every function but UPDATE
        { module: "DOCUMENT", actions: ["CREATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the documents", grantTo: ["admin", "client"] },
        { module: "DOCUMENT", actions: ["UPDATE"], description: "Manage the documents" },
    ],
});
