import ConfigManager from '@TenshiJS/config/ConfigManager';
import { returnUrlsOf } from '@TenshiJS/payments/ReturnUrls';

/*
    Where a payment comes back (2.1r.2): the addresses of the configuration with the reference of the payment; at the custom domain of a
    company only their origin changes. Who decides the domain, and that it is never one a request made up, is in ReturnHost.e2e.test.ts.
*/

const payments = ConfigManager.getInstance().getConfig().PAYMENTS;
const saved = { RETURN_URL: payments.RETURN_URL, CANCEL_URL: payments.CANCEL_URL };
const configure = (RETURN_URL: string, CANCEL_URL: string) => { Object.assign(payments, { RETURN_URL, CANCEL_URL }); };

describe('the addresses a payment comes back to', () => {
    beforeEach(() => configure('http://localhost:3001/billing/return', 'https://app.example.com/plans?canceled=1#plans'));
    afterAll(() => { Object.assign(payments, saved); });

    it('without a domain they are the ones of the configuration, with the reference next to what they already had', () => {
        expect(returnUrlsOf()).toEqual({ returnUrl: 'http://localhost:3001/billing/return', cancelUrl: 'https://app.example.com/plans?canceled=1#plans' });
        expect(returnUrlsOf(null, 'PAY-1')).toEqual({
            returnUrl: 'http://localhost:3001/billing/return?payment=PAY-1', cancelUrl: 'https://app.example.com/plans?canceled=1&payment=PAY-1#plans',
        });
    });

    it('at a domain only the origin changes, always with https and without the port', () => {
        expect(returnUrlsOf('app.acme.com', 'PAY-1')).toEqual({
            returnUrl: 'https://app.acme.com/billing/return?payment=PAY-1', cancelUrl: 'https://app.acme.com/plans?canceled=1&payment=PAY-1#plans',
        });
    });

    it('an address that is empty or cannot be read stays as it is: the provider says what is wrong', () => {
        configure('', '/plans');
        expect(returnUrlsOf('app.acme.com', 'PAY-1')).toEqual({ returnUrl: '', cancelUrl: '/plans' });
    });
});
