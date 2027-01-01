import { limitPoolWait } from '@TenshiJS/persistance/PoolWait';

/* The wait for a connection of the pool has an end: the one that waits fails, and a connection that comes later goes back. */

describe('limitPoolWait', () => {
    const poolOf = () => {
        const line: Array<(error: any, connection?: any) => void> = [];
        const pool = { getConnection: (done: (error: any, connection?: any) => void) => { line.push(done); } };
        limitPoolWait(pool, 20);
        const ask = () => new Promise<any>((resolve, reject) => pool.getConnection((error, connection) => error ? reject(error) : resolve(connection)));
        return { line, ask };
    };

    it('a connection that comes in time is given, and an error of the driver too', async () => {
        const { line, ask } = poolOf();
        const first = ask();
        line[0](null, 'connection');
        expect(await first).toBe('connection');
        const second = ask();
        line[1](new Error('refused'));
        await expect(second).rejects.toThrow('refused');
    });

    it('with none free it fails with what to look at, and the late connection goes back to the pool', async () => {
        const { line, ask } = poolOf();
        await expect(ask()).rejects.toMatchObject({ code: 'POOL_WAIT_TIMEOUT', message: expect.stringContaining('DB.CONNECTION_LIMIT') });
        const release = jest.fn();
        line[0](null, { release });
        expect(release).toHaveBeenCalledTimes(1);
    });
});
