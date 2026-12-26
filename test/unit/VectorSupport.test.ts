import {
    assertVector, detectVectorSupport, distanceFunction, fromVectorValue, toVectorBuffer, toVectorText,
    vectorTransformer, VectorValidationError, assertVectorSupport
} from '@TenshiJS/persistance/Vector/VectorSupport';
import { DatabaseStartupError } from '@TenshiJS/persistance/DatabaseErrors';

/** A DataSource that answers SELECT VERSION() and the probe of the vector functions. */
function fakeDataSource(type: string, version: string, functionsWork: boolean = true) {
    return {
        options: { type },
        query: async (sql: string) => {
            if (sql.startsWith('SELECT VERSION()')) return [{ version }];
            if (!functionsWork) throw Object.assign(new Error('FUNCTION VEC_DISTANCE_COSINE does not exist'), { code: 'ER_SP_DOES_NOT_EXIST' });
            return [{ d: 1 }];
        },
    } as any;
}

describe('vector values', () => {
    it('accepts only non-empty arrays of finite numbers of the right size', () => {
        expect(assertVector([0.1, -2, 3])).toEqual([0.1, -2, 3]);
        expect(assertVector([1, 2], 2)).toEqual([1, 2]);
        for (const bad of [[], 'x', null, [1, '2'], [1, NaN], [Infinity], { 0: 1 }]) {
            expect(() => assertVector(bad as any)).toThrow(VectorValidationError);
        }
        expect(() => assertVector([1, 2, 3], 2)).toThrow('2 dimensions');
    });

    it('writes the text form of VEC_FromText and never anything but numbers', () => {
        expect(toVectorText([1, 0.5, -0.25])).toBe('[1,0.5,-0.25]');
        expect(() => toVectorText(["1); DROP TABLE users; --"] as any)).toThrow(VectorValidationError);
    });

    it('converts number[] to the float32 binary form and back', () => {
        const vector = [0.5, -1.25, 3, 0];
        const buffer = toVectorBuffer(vector);
        expect(buffer.length).toBe(16);
        expect(fromVectorValue(buffer)).toEqual(vector);
        expect(fromVectorValue('[1,2,3]')).toEqual([1, 2, 3]);
        expect(fromVectorValue(null)).toBeNull();
        expect(fromVectorValue([1, '2'])).toEqual([1, 2]);
        expect(fromVectorValue(42)).toBeNull();
    });

    it('is the TypeORM transformer of a VECTOR column', () => {
        const stored = vectorTransformer.to([1, 2]);
        expect(Buffer.isBuffer(stored)).toBe(true);
        expect(vectorTransformer.from(stored)).toEqual([1, 2]);
        expect(vectorTransformer.to(null)).toBeNull();
        expect(vectorTransformer.to(undefined)).toBeUndefined();
        const operator = { type: 'isNull' };
        expect(vectorTransformer.to(operator)).toBe(operator);
        expect(() => vectorTransformer.to([1, NaN])).toThrow(VectorValidationError);
    });

    it('uses the distance function of the index', () => {
        expect(distanceFunction('cosine')).toBe('VEC_DISTANCE_COSINE');
        expect(distanceFunction('euclidean')).toBe('VEC_DISTANCE_EUCLIDEAN');
    });
});

describe('vector capability', () => {
    it('is supported by MariaDB 11.7 and later', async () => {
        expect(await detectVectorSupport(fakeDataSource('mariadb', '11.8.10-MariaDB'))).toEqual({ supported: true, version: '11.8.10-MariaDB', reason: null });
        expect((await detectVectorSupport(fakeDataSource('mariadb', '11.7.2-MariaDB-log'))).supported).toBe(true);
        expect((await detectVectorSupport(fakeDataSource('mariadb', '12.0.1-MariaDB'))).supported).toBe(true);
    });

    it('explains why it is not supported', async () => {
        expect((await detectVectorSupport(fakeDataSource('mariadb', '10.11.6-MariaDB'))).reason).toMatch(/needs 11\.7/);
        expect((await detectVectorSupport(fakeDataSource('mysql', '9.1.0'))).reason).toMatch(/not MariaDB/);
        expect((await detectVectorSupport(fakeDataSource('mssql', '16'))).reason).toMatch(/no vector support/);
        expect((await detectVectorSupport({ options: { type: 'postgres' }, query: async () => [] } as any)).reason).toMatch(/pgvector/);
        expect((await detectVectorSupport(fakeDataSource('mariadb', '11.8.1-MariaDB', false))).reason).toMatch(/refused/);
    });

    it('stops the start with a clear error when the module vector cannot work', async () => {
        await expect(assertVectorSupport(fakeDataSource('mariadb', '10.6.18-MariaDB'))).rejects.toThrow(DatabaseStartupError);
        await expect(assertVectorSupport(fakeDataSource('mariadb', '10.6.18-MariaDB'))).rejects.toThrow(/set MODULES.vector to false/);
        await expect(assertVectorSupport(fakeDataSource('mariadb', '11.8.10-MariaDB'))).resolves.toEqual(expect.objectContaining({ supported: true }));
    });
});
