import { defineModule } from "@TenshiJS/modules/defineModule";
import { CORE_VECTOR_MIGRATIONS_DIR } from "@TenshiJS/persistance/MigrationRunner";
import { vectorPrivacyHandler } from "@TenshiJS/builtin/ai/privacy/VectorPrivacy";

/**
 * Module vector: the vector support of MariaDB 11.7+ (the VECTOR type and the VEC_DISTANCE functions) and of
 * PostgreSQL with the extension pgvector (the same SQL, translated).
 * The start checks that the server has it. The module embeddings searches its vectors with it, and an
 * application can add VECTOR columns to its own entities (see tenshi/persistance/Vector/VectorSupport.ts
 * and the sample module semantic). VECTOR.DIMENSIONS, DISTANCE and M need a restart.
 *
 * Its old migration created ai_chunks, the table of the first RAG of the 2.0 development builds: it is
 * kept (a migration is never deleted) with whatever data it has, nothing reads it any more (the RAG is
 * the module rag), and the export and erasure of an account still reach its rows.
 */
export const vectorModule = defineModule({
    name: "vector",
    version: "2.0.0",
    description: "Vector support of MariaDB 11.7+ and of PostgreSQL with pgvector (the vectors of the module embeddings and of the entities of the application)",
    migrations: [CORE_VECTOR_MIGRATIONS_DIR],
    tables: ["ai_chunks"],
    privacy: [vectorPrivacyHandler],
});
