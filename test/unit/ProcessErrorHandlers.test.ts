import { EventEmitter } from 'events';
import { describeProcessError, registerProcessErrorHandlers } from '@TenshiJS/utils/processErrorHandlers';

describe('processErrorHandlers', () => {
    it('logs unhandled rejections (masked) and keeps the process running', () => {
        const target = new EventEmitter();
        const log = jest.fn();
        const shutdown = jest.fn();
        registerProcessErrorHandlers({ log, shutdown, target: target as any });

        target.emit('unhandledRejection', new Error('query failed password=Secret1!'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('[UNHANDLED REJECTION]'));
        expect(log.mock.calls[0][0]).not.toContain('Secret1!');
        expect(shutdown).not.toHaveBeenCalled();
    });

    it('logs uncaught exceptions and shuts down cleanly', () => {
        const target = new EventEmitter();
        const log = jest.fn();
        const shutdown = jest.fn();
        registerProcessErrorHandlers({ log, shutdown, target: target as any });

        target.emit('uncaughtException', new Error('broken state'));
        expect(log).toHaveBeenCalledWith(expect.stringContaining('[UNCAUGHT EXCEPTION]'));
        expect(shutdown).toHaveBeenCalledWith('uncaughtException');
    });

    it('describes errors and other values', () => {
        expect(describeProcessError(new Error('x'))).toContain('Error: x');
        expect(describeProcessError('text token=abc')).toBe('text token=***');
    });
});
