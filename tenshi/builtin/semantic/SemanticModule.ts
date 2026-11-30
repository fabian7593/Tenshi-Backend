import { defineModule } from "@TenshiJS/modules/defineModule";
import { VECTOR_SAMPLE_MIGRATIONS_DIR } from "@TenshiJS/persistance/MigrationRunner";
import { SemanticNote } from "@TenshiJS/entity/SemanticNote";
import SemanticNoteRoutes from "@TenshiJS/builtin/semantic/routers/SemanticNoteRoutes";
import { semanticNotePrivacyHandler } from "@TenshiJS/builtin/semantic/privacy/SemanticNotePrivacy";

/** Sample module semantic: notes found by meaning (vector search). Needs the module vector. */
export const semanticModule = defineModule({
    name: "semantic",
    version: "2.0.0",
    description: "Sample of semantic search over notes",
    dependsOn: ["vector"],
    routes: () => [new SemanticNoteRoutes()],
    entities: [SemanticNote],
    migrations: [VECTOR_SAMPLE_MIGRATIONS_DIR],
    privacy: [semanticNotePrivacyHandler],
    permissions: [
        { module: "SEMANTIC_NOTE", actions: ["CREATE", "GET_ALL"], description: "Manage the notes", grantTo: ["admin", "client"] },
        { module: "SEMANTIC_NOTE", actions: ["UPDATE", "DELETE", "GET_BY_ID"], description: "Manage the notes" },
    ],
});
