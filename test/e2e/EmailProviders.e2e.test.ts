import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { LogTransporter } from '@TenshiJS/services/EmailServices/Transporters/LogTransporter';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { requiredConsents } from '../support/consents';

/*
    The emails of the auth flows really go through the transporter chosen by EMAIL.PROVIDER (here the
    "log" provider: nothing leaves the machine), with the templates in the language of the user.
    The other e2e suites replace EmailService.sendEmail; this one does not.
*/

const ROOT = path.resolve(__dirname, '../..');
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const emailOf = (who: string) => `${run}-${who}@example.com`;
const messages = (language: string) => JSON.parse(fs.readFileSync(path.join(ROOT, `tenshi/data/json/emailMessages/emailMessages.${language}.json`), 'utf8'));

describeWithDb('e2e: register and forgot password send through the configured email provider (log)', () => {
    let app: Express;
    let sendMail: jest.SpyInstance;

    beforeAll(async () => {
        config.EMAIL.PROVIDER = 'log';
        EmailService.resetInstance();
        // The real LogTransporter runs (it renders the email); the spy only records what it received
        sendMail = jest.spyOn(LogTransporter.prototype, 'sendMail');
        app = await createApp();
    });

    afterAll(async () => {
        const ds = await Database.getInstance().catch(() => null);
        if (ds && ds.isInitialized) {
            await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
            await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
            await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
            // The sessions of the logins of the run
            await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
            // The audit rows and the login tickets of the run (logins, CRUD, social login states)
            await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
        }
        await Database.closeConnection();
        EmailService.resetInstance();
        jest.restoreAllMocks();
    });

    const lastEmailTo = (to: string) => [...sendMail.mock.calls].reverse().map(call => call[0]).find((options: any) => options.toMail === to);

    it('uses the log transporter of EMAIL.PROVIDER', () => {
        expect(EmailService.getInstance().getTransporterName()).toBe('log');
    });

    it('register: the confirmation email goes through the provider, in the language of the user (es)', async () => {
        const register = await request(app).post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'Correo', last_name: 'Prueba', email: emailOf('ana'), password: 'Valid#Pass1', role_code: 'CUSTOMER', language: 'es', consents: requiredConsents(),
        });
        expect(register.status).toBe(200);
        const email = lastEmailTo(emailOf('ana'));
        expect(email).toBeDefined();
        expect(email.subject).toBe(messages('es').registerEmailSubject);
        expect(email.message).toContain('/confirm/');
        expect(email.message).toContain('Hola');
        expect(await sendMail.mock.results[sendMail.mock.results.length - 1].value).toBe(true);

        const token = email.message.match(/\/confirm\/([A-Za-z0-9._-]+)/)[1];
        expect((await request(app).get(`/confirmation_register/${token}`)).status).toBe(200);
    });

    it('forgot password: the reset email goes through the provider (en by default)', async () => {
        await request(app).post('/auth/register').set('x-api-key', apiKey).send({
            first_name: 'Mail', last_name: 'Test', email: emailOf('ben'), password: 'Valid#Pass1', role_code: 'CUSTOMER', consents: requiredConsents(),
        }).expect(200);
        const confirmation = lastEmailTo(emailOf('ben')).message.match(/\/confirm\/([A-Za-z0-9._-]+)/)[1];
        await request(app).get(`/confirmation_register/${confirmation}`).expect(200);
        const before = sendMail.mock.calls.length;
        const forgot = await request(app).post('/forgot_password').set('x-api-key', apiKey).send({ email: emailOf('ben') });
        expect(forgot.status).toBe(200);
        expect(sendMail.mock.calls.length).toBe(before + 1);
        const email = lastEmailTo(emailOf('ben'));
        expect(email.subject).toBe(messages('en').forgotPasswordEmailSubject);
        expect(email.message).toMatch(/\/reset-password\/[A-Za-z0-9._-]+/);
    });
});
