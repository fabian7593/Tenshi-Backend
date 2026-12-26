import { DataSource, In } from 'typeorm';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import { detectVectorSupport, VectorValidationError } from '@TenshiJS/persistance/Vector/VectorSupport';
import { TestEmbedding, TEST_EMBEDDING_DIMENSIONS } from '../support/entities/TestEmbedding';
import { TestItem, TestPlainItem } from '../support/entities/TestItem';
import { describeWithDb, newRunId, onMySql } from '../support/testEnv';

const run = newRunId();
const INDEX = 'idx_tenshi_test_embeddings_embedding';
const COUNT = 400;

/** Deterministic pseudo-random numbers (the same data every run). */
function generator(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

function cosineDistance(a: number[], b: number[]): number {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return 1 - dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Float32 like the database stores them. */
const float32 = (vector: number[]) => Array.from(new Float32Array(vector));

describeWithDb('vectors on MariaDB 11.7+ and PostgreSQL with pgvector (VECTOR column, vector index, nearest neighbours)', () => {
    let dataSource: DataSource;
    let repository: GenericRepository;
    let supported = false;
    const stored: Array<{ id: number; vector: number[]; owner: string }> = [];
    const random = generator(20261124);

    beforeAll(async () => {
        dataSource = await Database.getInstance([TestItem, TestPlainItem, TestEmbedding]);
        supported = (await detectVectorSupport(dataSource)).supported;
        if (!supported) return;
        repository = new GenericRepository(TestEmbedding);
        await repository.ready();

        // 400 vectors of 8 dimensions, in 8 groups (two owners), inserted with the transformer (binary)
        const rows: Partial<TestEmbedding>[] = [];
        for (let i = 0; i < COUNT; i++) {
            const group = i % 8;
            const vector = Array.from({ length: TEST_EMBEDDING_DIMENSIONS }, (_, d) => (d === group ? 1 : 0) + (random() - 0.5) * 0.6);
            rows.push({ label: `${run}-${i}`, owner: i % 2 === 0 ? `${run}-alice` : `${run}-bob`, embedding: vector });
        }
        const saved = await dataSource.getRepository(TestEmbedding).save(rows);
        saved.forEach((row, i) => stored.push({ id: row.id, vector: float32(rows[i].embedding!), owner: rows[i].owner! }));
    });

    afterAll(async () => {
        if (supported) {
            await dataSource.getRepository(TestEmbedding).delete({ label: In(stored.map((_, i) => `${run}-${i}`)) });
        }
        await Database.closeConnection();
    });

    const itWithVectors = (name: string, fn: () => Promise<void>) => it(name, async () => {
        if (!supported) {
            console.warn(`skipped (the server has no vector support): ${name}`);
            return;
        }
        await fn();
    });

    it('detects the vector support of the server', async () => {
        const capability = await detectVectorSupport(dataSource);
        expect(typeof capability.version).toBe('string');
        if (/mariadb/i.test(capability.version)) {
            const [major, minor] = capability.version.split('.').map(Number);
            expect(capability.supported).toBe(major > 11 || (major === 11 && minor >= 7));
        }
    });

    // EXPLAIN is of each engine
    (onMySql() ? itWithVectors : it.skip)('uses the vector index (EXPLAIN) for ORDER BY VEC_DISTANCE_COSINE(...) LIMIT n', async () => {
        const query = await repository.buildNearestQuery({ column: 'embedding', vector: stored[0].vector, limit: 5 });
        const [sql, params] = query.getQueryAndParameters();
        expect(sql).toMatch(/ORDER BY VEC_DISTANCE_COSINE\(nearest\.`embedding`, VEC_FromText\(\?\)\) ASC LIMIT 5/);
        // The vector travels as a parameter, never in the SQL text
        expect(sql).not.toContain(String(stored[0].vector[0]));
        expect(params).toContain(JSON.stringify(stored[0].vector));

        const plan = await dataSource.query(`EXPLAIN ${sql}`, params);
        expect(plan[0].key).toBe(INDEX);

        // A distance that is not the one of the index cannot use it
        const euclidean = await repository.buildNearestQuery({ column: 'embedding', vector: stored[0].vector, limit: 5, distance: 'euclidean' });
        const [sql2, params2] = euclidean.getQueryAndParameters();
        expect((await dataSource.query(`EXPLAIN ${sql2}`, params2))[0].key).not.toBe(INDEX);
    });

    itWithVectors('returns the nearest neighbours in order, with their cosine distance', async () => {
        const query = stored[7].vector.map(v => v + 0.01);
        const results = await repository.findNearest({ column: 'embedding', vector: query, limit: 10 });
        expect(results).toHaveLength(10);
        expect(results[0].entity.id).toBe(stored[7].id);

        // Ordered by distance, and the distances are the real ones
        for (let i = 1; i < results.length; i++) {
            expect(results[i].distance).toBeGreaterThanOrEqual(results[i - 1].distance);
        }
        for (const result of results) {
            const row = stored.find(s => s.id === result.entity.id)!;
            expect(result.distance).toBeCloseTo(cosineDistance(row.vector, query), 4);
            // The embedding is not selected by default
            expect(result.entity.embedding).toBeUndefined();
        }

        // The approximate index finds (nearly) the same as a brute force search
        const exact = [...stored].sort((a, b) => cosineDistance(a.vector, query) - cosineDistance(b.vector, query)).slice(0, 10).map(s => s.id);
        const recall = results.filter(r => exact.includes(r.entity.id)).length / 10;
        expect(recall).toBeGreaterThanOrEqual(0.9);
    });

    itWithVectors('applies the filters of the route (owner scope) and the logical delete', async () => {
        const query = stored[2].vector;
        const onlyBob = await repository.findNearest({ column: 'embedding', vector: query, limit: 5, filters: { owner: `${run}-bob` } });
        expect(onlyBob.length).toBeGreaterThan(0);
        expect(onlyBob.every(r => r.entity.owner === `${run}-bob`)).toBe(true);

        await dataSource.getRepository(TestEmbedding).update({ id: stored[2].id }, { is_deleted: true });
        const visible = await repository.findNearest({ column: 'embedding', vector: query, limit: 3, hasLogicalDeleted: true });
        expect(visible.map(r => r.entity.id)).not.toContain(stored[2].id);
        await dataSource.getRepository(TestEmbedding).update({ id: stored[2].id }, { is_deleted: false });

        // A filter value is a parameter: an injection attempt only finds nothing
        const injected = await repository.findNearest({ column: 'embedding', vector: query, limit: 5, filters: { owner: "x' OR '1'='1" } });
        expect(injected).toEqual([]);
    });

    itWithVectors('writes and reads one vector with VEC_FromText / VEC_ToText', async () => {
        const vector = [0.5, -0.5, 0.25, 0, 1, 0, 0, 0.125];
        expect(await repository.setVector(stored[3].id, 'embedding', vector)).toBe(true);
        expect(await repository.getVector(stored[3].id, 'embedding')).toEqual(vector);
        expect(await repository.getVector(999999999, 'embedding')).toBeNull();
        // Read back through the entity transformer (binary)
        const row = await dataSource.getRepository(TestEmbedding).createQueryBuilder('e').addSelect('e.embedding').where('e.id = :id', { id: stored[3].id }).getOne();
        expect(row?.embedding).toEqual(vector);
    });

    itWithVectors('refuses invalid vectors, limits and columns before touching the database', async () => {
        await expect(repository.findNearest({ column: 'embedding', vector: [1, 2, 3], limit: 5 })).rejects.toThrow(VectorValidationError);
        await expect(repository.findNearest({ column: 'embedding', vector: stored[0].vector, limit: 0 })).rejects.toThrow(VectorValidationError);
        await expect(repository.findNearest({ column: 'embedding', vector: stored[0].vector, limit: 101, maxLimit: 100 })).rejects.toThrow('between 1 and 100');
        await expect(repository.findNearest({ column: 'label', vector: stored[0].vector })).rejects.toThrow('not a vector column');
        await expect(repository.setVector(stored[0].id, 'embedding', [NaN, 0, 0, 0, 0, 0, 0, 0])).rejects.toThrow(VectorValidationError);
    });
});
