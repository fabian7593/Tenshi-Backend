import { DataSource, ValueTransformer } from "typeorm";
import { DatabaseStartupError } from "tenshi/persistance/DatabaseErrors";
import { VectorDistance } from "tenshi/persistance/MigrationHelpers";

/*
    Generic vector support (opt-in, MariaDB 11.7 and later, or PostgreSQL with pgvector).

    Any entity can have a vector column:

        @Index("idx_notes_embedding", ["embedding"], { synchronize: false })   // the index comes from a migration
        @Column({ type: "vector", length: 384, transformer: vectorTransformer, select: false })
        embedding: number[];

    - the migration creates the column and its index: addVectorColumn() or vectorColumnDefinition()
      and vectorIndexDefinition() of tenshi/persistance/MigrationHelpers.ts;
    - GenericRepository.findNearest({ column, vector, limit, filters }) returns the nearest rows,
      ordered by VEC_DISTANCE_COSINE / VEC_DISTANCE_EUCLIDEAN(column, VEC_FromText(?)) LIMIT n, which
      is the form MariaDB answers with the vector index;
    - setVector() / getVector() write and read one vector with VEC_FromText / VEC_ToText.

    Tenshi never computes embeddings: the application gets the vectors from the model it wants
    (local or remote) and passes plain number arrays.
*/

/** The MariaDB distance function of a vector index distance. */
export function distanceFunction(distance: VectorDistance): string {
    return distance === "euclidean" ? "VEC_DISTANCE_EUCLIDEAN" : "VEC_DISTANCE_COSINE";
}

/** How each engine writes the three things a search with vectors needs. */
export interface VectorSql {
    /** The distance between a column and a parameter that has a vector as a text ("[0.1,0.2]"). */
    distance(column: string, parameter: string, kind: VectorDistance): string;
    /** A vector from a parameter with its text. */
    fromText(parameter: string): string;
    /** The text of the vector of a column. */
    toText(column: string): string;
}

/** The SQL of the vectors of the engine: the functions of MariaDB, or the operators of pgvector. */
export function vectorSql(engine: string): VectorSql {
    if (engine === "postgres") {
        const fromText = (parameter: string): string => `CAST(${parameter} AS vector)`;
        return { fromText, toText: column => `CAST(${column} AS text)`, distance: (column, parameter, kind) => `(${column} ${kind === "euclidean" ? "<->" : "<=>"} ${fromText(parameter)})` };
    }
    const fromText = (parameter: string): string => `VEC_FromText(${parameter})`;
    return { fromText, toText: column => `VEC_ToText(${column})`, distance: (column, parameter, kind) => `${distanceFunction(kind)}(${column}, ${fromText(parameter)})` };
}

/**
 * Checks a vector that came from a client or a model: an array of finite numbers, of
 * [dimensions] items when given. Returns the same array.
 */
export function assertVector(vector: unknown, dimensions?: number | null): number[] {
    if (!Array.isArray(vector) || vector.length === 0) {
        throw new VectorValidationError("The vector must be a non-empty array of numbers");
    }
    if (dimensions && vector.length !== dimensions) {
        throw new VectorValidationError(`The vector must have ${dimensions} dimensions (it has ${vector.length})`);
    }
    for (const value of vector) {
        if (typeof value !== "number" || !Number.isFinite(value)) {
            throw new VectorValidationError("Every item of the vector must be a finite number");
        }
    }
    return vector as number[];
}

/** A vector the client sent that is not valid (the routes answer 400 with this message). */
export class VectorValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "VectorValidationError";
    }
}

/** The text form VEC_FromText() reads: "[0.1,0.2,0.3]". */
export function toVectorText(vector: number[], dimensions?: number | null): string {
    return JSON.stringify(assertVector(vector, dimensions));
}

/** number[] from what the database returns: the binary form (float32 little endian) or VEC_ToText(). */
export function fromVectorValue(value: unknown): number[] | null {
    if (value === null || value === undefined) {
        return null;
    }
    if (Buffer.isBuffer(value)) {
        const result: number[] = [];
        for (let offset = 0; offset + 4 <= value.length; offset += 4) {
            result.push(value.readFloatLE(offset));
        }
        return result;
    }
    if (typeof value === "string") {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed.map(Number) : null;
    }
    if (Array.isArray(value)) {
        return value.map(Number);
    }
    return null;
}

/** The binary form of a vector (float32 little endian), what a VECTOR column stores. */
export function toVectorBuffer(vector: number[]): Buffer {
    const buffer = Buffer.alloc(vector.length * 4);
    vector.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    return buffer;
}

/** TypeORM transformer of a VECTOR column: number[] in the entity, binary in the database. */
export const vectorTransformer: ValueTransformer = {
    to: (value: unknown) => {
        if (value === null || value === undefined) return value;
        // A FindOperator (In, Not...) or a raw value is passed through
        if (!Array.isArray(value)) return value;
        return toVectorBuffer(assertVector(value));
    },
    from: (value: unknown) => fromVectorValue(value),
};

/** What the server can do with vectors. */
export interface VectorCapability {
    supported: boolean;
    /** SELECT VERSION() */
    version: string;
    /** Why not, when it is not supported */
    reason: string | null;
}

/** Major.minor of "11.8.10-MariaDB-log" → [11, 8]. */
function versionParts(version: string): [number, number] {
    const match = String(version).match(/^(\d+)\.(\d+)/);
    return match ? [Number(match[1]), Number(match[2])] : [0, 0];
}

/**
 * Asks the server whether it has the VECTOR type, the vector index and the distance functions
 * (MariaDB 11.7+), or the extension pgvector (PostgreSQL). MySQL 9 Community has the type but no index nor distance functions.
 */
export async function detectVectorSupport(dataSource: DataSource): Promise<VectorCapability> {
    const type = dataSource.options.type;
    if (type === "postgres") {
        const [found] = await dataSource.query("SELECT extversion AS \"version\" FROM pg_extension WHERE extname = 'vector'");
        return found ? { supported: true, version: `pgvector ${found.version}`, reason: null }
            : { supported: false, version: "", reason: "the database has no extension vector (pgvector)" };
    }
    if (type !== "mariadb" && type !== "mysql") {
        return { supported: false, version: "", reason: `DB.TYPE "${type}" has no vector support in Tenshi (MariaDB 11.7+, or PostgreSQL with pgvector)` };
    }

    const rows = await dataSource.query("SELECT VERSION() AS version");
    const version = String(rows?.[0]?.version ?? "");
    if (!/mariadb/i.test(version)) {
        return { supported: false, version, reason: `the server ${version} is not MariaDB (vectors need MariaDB 11.7+)` };
    }
    const [major, minor] = versionParts(version);
    if (major < 11 || (major === 11 && minor < 7)) {
        return { supported: false, version, reason: `MariaDB ${version} has no VECTOR type (it needs 11.7+)` };
    }
    try {
        await dataSource.query("SELECT VEC_DISTANCE_COSINE(VEC_FromText('[1,0]'), VEC_FromText('[0,1]')) AS d");
    } catch (error: any) {
        return { supported: false, version, reason: `MariaDB ${version} refused the vector functions (${error?.code ?? "error"})` };
    }
    return { supported: true, version, reason: null };
}

/** Throws a clear error when the module vector is on and the server cannot do it. */
export async function assertVectorSupport(dataSource: DataSource): Promise<VectorCapability> {
    const capability = await detectVectorSupport(dataSource);
    if (!capability.supported) {
        throw new DatabaseStartupError(
            `The module vector (MODULES.vector) is on but ${capability.reason}. Upgrade the server or set MODULES.vector to false.`,
            "vector_unsupported");
    }
    return capability;
}
