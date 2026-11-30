import { Request, Response } from 'express';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import Validations from '@TenshiJS/helpers/Validations';
import jsonwebtoken from 'jsonwebtoken';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import JWTObject from '@TenshiJS/objects/JWTObject';

/** A response double that records the status and the JSON body. */
export interface FakeResponse extends Response {
    statusCode: number;
    body: any;
    headersSent: boolean;
}

export function fakeResponse(): FakeResponse {
    const res: any = {
        statusCode: 200,
        body: undefined,
        headersSent: false,
        locals: {},
        headers: {} as Record<string, string>,
        status(code: number) { this.statusCode = code; return this; },
        json(body: any) { this.body = body; this.headersSent = true; return this; },
        send(body: any) { this.body = body; this.headersSent = true; return this; },
        header(name: string, value: string) { this.headers[name.toLowerCase()] = value; return this; },
        setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; return this; },
        set(name: string, value: string) { this.headers[name.toLowerCase()] = value; return this; },
    };
    return res as FakeResponse;
}

export function fakeRequest(parts: Partial<Request> = {}): Request {
    return { headers: {}, query: {}, params: {}, body: {}, ...parts } as unknown as Request;
}

/** Fills res.locals like StartMiddleware does. */
export function withLocals(req: Request, res: FakeResponse, jwtData: JWTObject | null): void {
    const httpExec = new HttpAction(res);
    res.locals.httpExec = httpExec;
    res.locals.validation = new Validations(req, httpExec);
    res.locals.jwtData = jwtData;
}

/** An access token signed now with the configured main secret (tests never store tokens). */
export function signAccessToken(claims: Partial<JWTObject> = {}, options: jsonwebtoken.SignOptions = {}): string {
    const config = ConfigManager.getInstance().getConfig();
    return jsonwebtoken.sign(
        { id: 'test-user', email: 'tester@example.com', role: config.SERVER.SUPER_ADMIN_ROLE, ...claims },
        config.JWT.MAIN_TOKEN.SECRET_KEY,
        { algorithm: 'HS256', expiresIn: '10m', ...options }
    );
}
