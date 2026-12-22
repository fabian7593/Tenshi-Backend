import ConfigManager from '@TenshiJS/config/ConfigManager';
import { RequestHandler } from '@TenshiJS/generics/index';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { FindManyOptions } from "typeorm";
import GenericValidation, { getSuperAdminRole, isSuperAdminRole } from '@TenshiJS/generics/Validation/GenericValidation';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import { Request, Response } from 'express';
import Validations from '@TenshiJS/helpers/Validations';
import JWTObject from '@TenshiJS/objects/JWTObject';
import { ConstFunctions, ConstGeneral } from '@TenshiJS/consts/Const';
import { ConstRegex } from '@TenshiJS/consts/Const';
import { blockToken, clearTokenCacheForTests, closeSessionsSignedBefore } from '@TenshiJS/utils/nodeCacheUtils';
import { signAccessToken } from '../support/http';
import { restoreRoles, useRoles } from '../support/fakeRoles';
import { requiredOnEdit } from '@TenshiJS/helpers/RequiredFields';

const config = ConfigManager.getInstance().getConfig();

describe('GenericValidation', () => {
    let genericValidation: GenericValidation;
    let req: Request;
    let res: Response;
    let validation: Validations;
    let httpExec: HttpAction;
    let jwtData: JWTObject | null = null;

    // The token is signed for each run with the configured secret: nothing stored in the config
    let jwt = '';
    const roleValidate = 'TEST';

    // A role that has no module: every permission check of it is denied
    beforeAll(() => useRoles([{ code: 'CUSTOMER', is_public: true, modules: [] }]));
    afterAll(() => restoreRoles());

    beforeAll(() => {
        jwt = signAccessToken({ id: 'a1b2c3', email: 'tester@example.com', role: config.SERVER.SUPER_ADMIN_ROLE });
    });

    beforeEach(async () => {
        clearTokenCacheForTests();
        req = {
            headers: {
                'authorization': jwt
            }
        } as Request;

        res = {
            json: jest.fn(),
            status: jest.fn().mockReturnThis(),
            locals: {},
        } as unknown as Response;

        genericValidation = new GenericValidation();
        httpExec = new HttpAction(res);
        res.locals.httpExec = httpExec;

    });


    const validateJWT = async () => {
        validation = new Validations(req, httpExec);
        jwtData = await validation.validateRequireJWT();

        if (!jwtData) {
            throw new Error('JWT validation failed');
        }
    };


    describe('Validate All About Request Handler Builder Validations', () => {

        beforeEach(async () => {
            await validateJWT();
        });


        //************************************************ */
        // Validate JWT
        //************************************************ */
        it('Should SUCCESS Validate JWT', async () => {
            jwtData = await validation.validateRequireJWT();
            expect(jwtData).toEqual(expect.objectContaining({
                id: expect.any(String),
                email: expect.any(String),
                role: expect.any(String),
                exp: expect.any(Number),
                iat: expect.any(Number),
            }));
        });

        it('Should SUCCESS Validate JWT with the Bearer prefix', async () => {
            req = { headers: { 'authorization': `Bearer ${jwt}` } } as Request;
            const result = await new Validations(req, httpExec).validateRequireJWT();
            expect(result?.id).toBe('a1b2c3');
        });

        it('Should FAIL Validate JWT', async () => {
            req = {
                headers: {
                    'authorization': "INVALID JWT"
                }
            } as Request;
            const validation = new Validations(req, httpExec);
            jwtData = await validation.validateRequireJWT();
            expect(jwtData).toEqual(null);

            req = {
                headers: {}
            } as Request;
            const validation2 = new Validations(req, httpExec);
            jwtData = await validation2.validateRequireJWT();
            expect(jwtData).toEqual(null);
        });

        it('a request without a session, or with one that is not valid or expired, is a 401 that says to sign in', async () => {
            const answerOf = async (headers: Record<string, string>) => {
                const reply = { json: jest.fn(), status: jest.fn().mockReturnThis(), locals: {} } as unknown as Response;
                expect(await new Validations({ headers } as unknown as Request, new HttpAction(reply)).validateRequireJWT()).toBeNull();
                return { status: (reply.status as jest.Mock).mock.calls[0][0], info: (reply.json as jest.Mock).mock.calls[0][0].info };
            };
            const expired = signAccessToken({ id: 'a1b2c3', email: 'tester@example.com', role: 'CUSTOMER' }, { expiresIn: -60 });
            expect(await answerOf({})).toEqual({ status: 401, info: expect.stringMatching(/^You are not signed in: sign in/) });
            for (const authorization of [expired, 'Bearer not-a-token']) {
                expect(await answerOf({ authorization })).toEqual({ status: 401, info: expect.stringMatching(/not valid or has expired: sign in again/) });
            }
        });

        it('Should FAIL Validate a blocked JWT, with or without the Bearer prefix', async () => {
            await blockToken(jwt);
            for (const header of [jwt, `Bearer ${jwt}`, `bearer  ${jwt}`]) {
                req = { headers: { 'authorization': header } } as Request;
                expect(await new Validations(req, httpExec).validateRequireJWT()).toBeNull();
            }
        });

        it('Should FAIL Validate a JWT signed before its sessions were closed', async () => {
            closeSessionsSignedBefore('a1b2c3', Math.floor(Date.now() / 1000) + 5);
            req = { headers: { 'authorization': jwt } } as Request;
            expect(await new Validations(req, httpExec).validateRequireJWT()).toBeNull();
        });

        it('Should SUCCESS and FAIL Validate API key', () => {
            req = { headers: { 'x-api-key': config.SERVER.SECRET_API_KEY } } as unknown as Request;
            expect(new Validations(req, httpExec).validateRequireSecretApiKey()).toBe(true);
            req = { headers: { 'x-api-key': 'wrong' } } as unknown as Request;
            expect(new Validations(req, httpExec).validateRequireSecretApiKey()).toBeNull();
            req = { headers: {} } as unknown as Request;
            expect(new Validations(req, httpExec).validateRequireSecretApiKey()).toBeNull();
        });



         //************************************************ */
        // Validate ROLE
        //************************************************ */
        it('Should SUCCESS Validate Role', async () => {

            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .isValidateRole(roleValidate)
                    .build();

            const isValid = await genericValidation.validateRole(requestHandler, jwtData!.role, ConstFunctions.GET_ALL, httpExec);
            expect(isValid).toBe(true);
        });

        it('Should FAIL Validate Role', async () => {
             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .isValidateRole("INVALID ROLE")
                     .build();

             // The super admin has every permission, always; another role does not have this module
             expect(await genericValidation.validateRole(requestHandler, jwtData!.role, ConstFunctions.GET_ALL, httpExec)).toBe(true);
             const isValid = await genericValidation.validateRole(requestHandler, 'CUSTOMER', ConstFunctions.GET_ALL, httpExec);
             expect(isValid).toBe(undefined);

             const requestHandler2: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .isValidateRole(roleValidate)
                     .build();

             const isValid2 = await genericValidation.validateRole(requestHandler2, "INVALID ROLE", ConstFunctions.GET_ALL, httpExec);
             expect(isValid2).toBe(undefined);
         });

        it('Should FAIL Validate Role without JWT (before, the validation was skipped)', async () => {
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req).isValidateRole(roleValidate).build();
            expect(await genericValidation.validateRole(requestHandler, null, ConstFunctions.GET_ALL, httpExec)).toBe(undefined);
            expect(await genericValidation.validateRole(requestHandler, undefined, ConstFunctions.GET_ALL, httpExec)).toBe(undefined);
            expect(res.status).toHaveBeenLastCalledWith(401);

            // A route without role validation does not need a role
            const open: RequestHandler = new RequestHandlerBuilder(res, req).build();
            expect(await genericValidation.validateRole(open, null, ConstFunctions.GET_ALL, httpExec)).toBe(true);
        });

        it('A7: knows the super admin role from SERVER.SUPER_ADMIN_ROLE', () => {
            expect(getSuperAdminRole()).toBe(config.SERVER.SUPER_ADMIN_ROLE);
            expect(isSuperAdminRole(config.SERVER.SUPER_ADMIN_ROLE)).toBe(true);
            expect(isSuperAdminRole('CUSTOMER')).toBe(false);
            expect(isSuperAdminRole(null)).toBe(false);
        });


        //************************************************ */
        // Validate Required Fields
        //************************************************ */
         it('Should SUCCESS Validate Required Fields', async () => {

            req.body = { 'code': 'code' };

            const requiredBodyListTest: Array<string> = [
                req.body.code
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRequiredFiles(requiredBodyListTest)
                     .build();

             const isValid = await genericValidation.validateRequiredFields(requestHandler, validation);
             expect(isValid).toBe(true);

         });


         it('Should FAIL Validate Required Fields', async () => {
            req.body = { };

            const requiredBodyListTest: Array<string> = [
                req.body.code
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRequiredFiles(requiredBodyListTest)
                     .build();

             const isValid = await genericValidation.validateRequiredFields(requestHandler, validation);
             expect(isValid).toBe(false);

         });

         it('a required field that is empty or only spaces is missing: a name of spaces is no name', () => {
            for (const blank of ['', '   ']) {
                const requestHandler = new RequestHandlerBuilder(res, req).setRequiredFiles([blank], ['first_name']).build();
                expect(genericValidation.validateRequiredFields(requestHandler, validation)).toBe(false);
            }
         });

         it('requiredOnEdit: what is not sent keeps its value, and what is sent empty is refused', () => {
            const list = (request: any) => [request.body.first_name, request.body.level];
            const missing = (body: any) => requiredOnEdit(list, { body } as any).filter(value => value.trim() === '').length;
            expect(missing({})).toBe(0);
            expect(missing({ first_name: 'Ana', level: 0 })).toBe(0);
            expect(missing({ first_name: ' ' })).toBe(1);
            expect(missing({ first_name: null, level: 1 })).toBe(1);
         });

         it('Should validate required fields of bulk items', () => {
            expect(genericValidation.validateMultipleRequiredFields(['a', 'b'], { a: 1, b: 'x' })).toBe(true);
            expect(genericValidation.validateMultipleRequiredFields(['a', 'b'], { a: 1, b: '' })).toBe(false);
            expect(genericValidation.validateMultipleRequiredFields(null, { a: 1 })).toBe(false);
         });


        //************************************************ */
        // Validate Have Filters
        //************************************************ */
         it('Should SUCCESS Validate Have Filters', async () => {

            const options: FindManyOptions = {};
            options.where = { ...options.where, testFilter: "TEstFilter" };

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setFilters(options)
                     .build();

             const isValid = await genericValidation.validateHaveFilters(requestHandler, httpExec);
             expect(isValid).toBe(true);

         });

         it('Should FAIL Validate Have Filters', async () => {

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .build();

             const isValid = await genericValidation.validateHaveFilters(requestHandler, httpExec);
             expect(isValid).toBe(undefined);

         });


        //************************************************ */
        // Validate Regex
        //************************************************ */
        it('Should SUCCESS Validate Regex Email', async () => {

            const regexValidatorList: [string, string][] = [
                [ConstRegex.EMAIL_REGEX, 'tenshi.user@example.com']
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRegexValidation(regexValidatorList)
                     .build();

             const isValid = await genericValidation.validateRegex(requestHandler, validation);
             expect(isValid).toBe(true);

         });

         it('Should FAIL Validate Regex Email', async () => {
            req.body = { 'email': 'Invalid Email' };
            const regexValidatorList: [string, string][] = [
                [ConstRegex.EMAIL_REGEX, req.body.email as string]
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRegexValidation(regexValidatorList)
                     .build();

            const isValid = await genericValidation.validateRegex(requestHandler, validation);
             expect(isValid).toBe(false);
         });

         it('Should SUCCESS Validate Regex Password', async () => {

            req.body = { 'password': 'Sample#Pass9' };
            const regexValidatorList: [string, string][] = [
                [ConstRegex.PASSWORD_REQUIRED_REGEX, req.body.password as string]
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRegexValidation(regexValidatorList)
                     .build();

            // The password has its own policy: the regex step leaves it, the policy step checks it
            expect(await genericValidation.validateRegex(requestHandler, validation)).toBe(true);
            expect(await genericValidation.validatePasswordPolicy(requestHandler)).toBe(true);
            expect(res.status).not.toHaveBeenCalled();
         });

         it('Should FAIL Validate Regex Password', async () => {
            req.body = { password: 'Invalid Password', email: 'someone@example.com' };
            const regexValidatorList: [string, string][] = [
                [ConstRegex.PASSWORD_REQUIRED_REGEX, req.body.password as string]
            ];

             const requestHandler: RequestHandler =
                 new RequestHandlerBuilder(res, req)
                     .setRegexValidation(regexValidatorList)
                     .build();

            // The regex step does not check the password (the policy step does)
            expect(await genericValidation.validateRegex(requestHandler, validation)).toBe(true);
            expect(await genericValidation.validatePasswordPolicy(requestHandler)).toBe(false);
            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                data: { field: 'password', rules: ['missing_digit', 'missing_symbol'] },
            }));
         });

         it('Should not check a password that is not sent, or a route without the password rule', async () => {
            const handler = (list: [string, string][]) => new RequestHandlerBuilder(res, req).setRegexValidation(list).build();
            req.body = {};
            expect(await genericValidation.validatePasswordPolicy(handler([[ConstRegex.PASSWORD_REQUIRED_REGEX, undefined as any]]))).toBe(true);
            expect(await genericValidation.validatePasswordPolicy(handler([[ConstRegex.EMAIL_REGEX, 'a@b.co']]))).toBe(true);
            expect(await genericValidation.validatePasswordPolicy(new RequestHandlerBuilder(res, req).build())).toBe(true);
            expect(res.status).not.toHaveBeenCalled();
         });

         it('Should validate the regex of bulk items', () => {
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setRegexValidation([[ConstRegex.EMAIL_REGEX, 'email']])
                .build();
            expect(genericValidation.validateMultipleRegexPerItem(requestHandler, validation, { email: 'ok@example.com' })).toBe(true);
            expect(genericValidation.validateMultipleRegexPerItem(requestHandler, validation, { email: 'bad' })).toBe('Incorrect Email Format');
         });


        it('Should SUCCESS body.userId exists', () => {
            const body = {}; // Create an empty object without 'userId'
            const id : number = 123;  // Example ID to be set

            // Call the method to be tested
            const result = genericValidation.setUserId(body, id);

            // Ensure that 'userId' now exists in the object
            expect(result.hasOwnProperty(ConstGeneral.USER_ID)).toBe(true);

            // Check that 'userId' was correctly set in the object
            expect(result.user_id).toBe(id);
          });

          it('Should FAIL body.userId exists', () => {
            const body = {"user_id":777}; // Create an empty object without 'userId'

            // Call the method to be tested
            const result = genericValidation.setUserId(body, 1);

            // Ensure that 'userId' now exists in the object
            expect(result.hasOwnProperty(ConstGeneral.USER_ID)).toBe(true);

            // Check that 'userId' was correctly set in the object
            expect(result.user_id).toBe(777);
          });

          it('A2: setUserId does nothing without a JWT id', () => {
            expect(genericValidation.setUserId({}, null)).toEqual({});
            expect(genericValidation.setUserId({}, undefined)).toEqual({});
            expect(genericValidation.setUserId(null, 5)).toBeNull();
          });


          it('Should SUCCESS Id From Query', () => {
            req.query = {};
            req.query[ConstGeneral.ID] = '777';
            const result = genericValidation.getIdFromQuery(validation, httpExec);
            expect(result).toBe(777);

            req.query = { id: 'a-uuid-value' };
            expect(genericValidation.getIdFromQuery(validation, httpExec)).toBe('a-uuid-value');

            req.query = {};
            const result2 = genericValidation.getIdFromQuery(validation, httpExec);
            expect(result2).toBe(null);
          });


          it('Should SUCCESS Code From Query', () => {
            req.query = {};
            req.query[ConstGeneral.CODE] = '777';
            const result = genericValidation.getCodeFromQuery(validation, httpExec);
            expect(result).toBe('777');


            req.query = {};
            const result2 = genericValidation.getCodeFromQuery(validation, httpExec);
            expect(result2).toBe(null);
          });

          it('Should build nested values for the dynamic role filters', () => {
            expect(genericValidation.setNestedValueToObjectPath({}, 'owner.id', 5)).toEqual({ owner: { id: 5 } });
          });
    });
});
