import path from 'path';

/*
    The messages of the application (src/data/json/messages.json) are added to the ones of the framework
    (tenshi/data/json/messages.json) and may rewrite them.
*/
const APP_MESSAGES = path.resolve(__dirname, '../../src/data/json/messages.json');

function loadGetMessage(appMessages: Record<string, string> | null): (key: string) => string {
    let getMessage: (key: string) => string = () => '';
    jest.isolateModules(() => {
        if (appMessages === null) {
            jest.doMock(APP_MESSAGES, () => { throw new Error('no messages file'); });
        } else {
            jest.doMock(APP_MESSAGES, () => appMessages);
        }
        getMessage = require('@TenshiJS/utils/jsonUtils').getMessage;
    });
    return getMessage;
}

describe('the messages of the application and of the framework', () => {
    afterEach(() => jest.dontMock(APP_MESSAGES));

    it('answers the messages of the framework', () => {
        expect(loadGetMessage({})('AI_SUCCESS')).toBe('AI request completed');
    });

    it('adds the messages of the application and lets them rewrite the ones of the framework', () => {
        const getMessage = loadGetMessage({ ORDER_SHIPPED: 'Your order is on its way', AI_SUCCESS: 'Listo' });
        expect(getMessage('ORDER_SHIPPED')).toBe('Your order is on its way');
        expect(getMessage('AI_SUCCESS')).toBe('Listo');
        expect(getMessage('DONT_EXISTS')).toBe("Entry doesn't exists");
    });

    it('works without a messages file in the application', () => {
        const getMessage = loadGetMessage(null);
        expect(getMessage('AI_SUCCESS')).toBe('AI request completed');
    });

    it('says which key is missing, and answers an empty key as it is', () => {
        const getMessage = loadGetMessage({});
        expect(getMessage('NOT_A_MESSAGE')).toBe('Message Missed : NOT_A_MESSAGE');
        expect(getMessage('')).toBe('');
    });
});
