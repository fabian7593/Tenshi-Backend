import { config } from "@TenshiJS/index";
import { requiredFields } from "@TenshiJS/errors/FieldErrors";
import { UserRepository, verifyPassword } from "@TenshiJS/builtin/user";
import { ConstGeneral, ConstHTTPRequest, ConstMessagesJson, ConstTemplate } from "@TenshiJS/consts/Const";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { User } from "@TenshiJS/entity/User";
import { Consent } from "@TenshiJS/entity/Consent";
import { RequestHandler } from "@TenshiJS/generics";
import GenericController from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { followNewsConsent } from "@TenshiJS/services/EmailServices/Newsletter";
import { blockToken, normalizeToken } from "@TenshiJS/utils/nodeCacheUtils";
import ConsentRepository from "@TenshiJS/builtin/privacy/repositories/ConsentRepository";
import { isKnownConsentType, parseConsent, parseConsentList } from "@TenshiJS/builtin/privacy/validations/ConsentValidations";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { PrivacyService } from "@TenshiJS/builtin/privacy/services/PrivacyService";
import { TwoFactorService } from "@TenshiJS/builtin/auth/services/TwoFactorService";
import { AccountLock } from "@TenshiJS/builtin/auth/services/AccountLock";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";
import { answerRuleErrorOrGeneral } from "@TenshiJS/errors/answerRuleError";

/*
    Privacy routes of the logged-in user (see PrivacyRoutes.ts): consents, export of the personal
    data, and deletion of the account. They only touch the data of the user of the JWT, so they need
    no permission module: every user can use them.

    They help to comply with laws such as Costa Rica's Ley 8968 or the GDPR (consent, access,
    erasure); they do not guarantee compliance by themselves.
*/

function consentToResponse(consent: Consent) {
    return {
        type: consent.type, version: consent.version, granted_at: consent.granted_at,
        revoked_at: consent.revoked_at, active: consent.revoked_at === null,
    };
}

export default class PrivacyController extends GenericController {

    private readonly consents = new ConsentRepository();
    private readonly privacy = new PrivacyService();
    private readonly twoFactor: TwoFactorService;
    private readonly accountLock: AccountLock;

    constructor() {
        super(User, new UserRepository);
        this.twoFactor = new TwoFactorService(this.getRepository() as UserRepository);
        this.accountLock = new AccountLock(this.getRepository() as UserRepository);
    }

    private httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    private userId(reqHandler: RequestHandler): string {
        const jwtData: JWTObject = reqHandler.getResponse().locals.jwtData;
        return String(jwtData.id);
    }

    //*************************************** */
    //   Consents
    //*************************************** */

    /** GET /privacy/consents: the history of the consents of the user. */
    async listConsents(reqHandler: RequestHandler): Promise<any> {
        try {
            const consents = await this.consents.listForUser(this.userId(reqHandler));
            return this.httpExec(reqHandler).successAction(consents.map(consentToResponse), ConstHTTPRequest.GET_ALL_SUCCESS);
        } catch (error) {
            return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /** POST /privacy/consents { type, version }: grants a consent (one of PRIVACY.CONSENT_TYPES). */
    async grantConsent(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const body = reqHandler.getRequest().body ?? {};
            if (body.type === undefined || body.version === undefined) {
                return httpExec.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields([...(body.type === undefined ? ["type"] : []), ...(body.version === undefined ? ["version"] : [])]));
            }
            const consent = parseConsent(body);
            if (consent === null) {
                return httpExec.validationError(ConstMessagesJson.CONSENT_TYPE_UNKNOWN);
            }
            const userId = this.userId(reqHandler);
            const context = eventContextOf(reqHandler.getResponse());
            const saved = await withTransaction(async (manager) => {
                const row = await this.consents.withManager(manager).grant(userId, consent, reqHandler.getResponse().locals.ipAddress ?? null);
                await followNewsConsent(userId, [consent.type], true, context, manager);
                return row;
            });
            await eventBus.publish("consent.granted", { userId, type: consent.type, version: consent.version, context });
            return httpExec.successAction(consentToResponse(saved), ConstMessagesJson.CONSENT_GRANTED);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /**
     * POST /privacy/consents/batch { consents: [{ type, version }] }: grants several consents at once (at most 20), all or none: one
     * of an unknown type, or an empty list, is a 400 and nothing is saved. It is how a screen that asks the account to accept the
     * new terms and privacy policy (GET /me/context consents_missing) answers with one call.
     */
    async grantConsents(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const raw = reqHandler.getRequest().body?.consents;
            const list = Array.isArray(raw) && raw.length > 0 ? parseConsentList(raw) : null;
            if (list === null) {
                return httpExec.validationError(ConstMessagesJson.CONSENT_TYPE_UNKNOWN);
            }
            const userId = this.userId(reqHandler);
            const ipAddress = reqHandler.getResponse().locals.ipAddress ?? null;
            const context = eventContextOf(reqHandler.getResponse());
            const saved = await withTransaction(async (manager) => {
                const repository = this.consents.withManager(manager);
                const rows: Consent[] = [];
                for (const consent of list) rows.push(await repository.grant(userId, consent, ipAddress));
                await followNewsConsent(userId, list.map(consent => consent.type), true, context, manager);
                return rows;
            });
            for (const consent of list) {
                await eventBus.publish("consent.granted", { userId, type: consent.type, version: consent.version, context });
            }
            return httpExec.successAction(saved.map(consentToResponse), ConstMessagesJson.CONSENT_GRANTED);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /** DELETE /privacy/consents/:type: revokes the active consents of that type. */
    async revokeConsent(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const type = reqHandler.getRequest().params?.type;
            if (!isKnownConsentType(type)) {
                return httpExec.validationError(ConstMessagesJson.CONSENT_TYPE_UNKNOWN);
            }
            const userId = this.userId(reqHandler);
            const context = eventContextOf(reqHandler.getResponse());
            const revoked = await withTransaction(async (manager) => {
                const rows = await this.consents.withManager(manager).revoke(userId, type);
                await followNewsConsent(userId, [type], false, context, manager);
                return rows;
            });
            if (revoked > 0) {
                await eventBus.publish("consent.revoked", { userId, type, context });
            }
            return httpExec.successAction({ type, revoked }, ConstMessagesJson.CONSENT_REVOKED);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    //*************************************** */
    //   Export and deletion
    //*************************************** */

    /** GET /privacy/export: every personal data the modules keep about the user, as JSON. */
    async exportData(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const userId = this.userId(reqHandler);
            const data = await this.privacy.exportData(userId);
            await eventBus.publish("privacy.data_exported", { userId, context: eventContextOf(reqHandler.getResponse()) });
            const res = reqHandler.getResponse();
            res.setHeader("Content-Disposition", `attachment; filename="personal-data-${new Date().toISOString().slice(0, 10)}.json"`);
            res.setHeader("Cache-Control", "private, no-store");
            return httpExec.successAction(data, ConstMessagesJson.PRIVACY_EXPORT_SUCCESS);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /**
     * Confirms it is the owner who asks (a stolen token alone must not delete an account):
     *  - with 2FA on: a code of the authenticator app (or a recovery code);
     *  - else with a password: the password;
     *  - else (social login only): a recent login, a token younger than PRIVACY.REAUTH_MAX_AGE_SECONDS.
     */
    private async reauthenticated(reqHandler: RequestHandler, user: User): Promise<boolean> {
        const { password, code } = reqHandler.getRequest().body ?? {};
        if (user.two_factor_enabled) {
            return this.twoFactor.verifyCode(user, code);
        }
        if (user.has_password) {
            return typeof password === "string" && await verifyPassword(password, user.password);
        }
        const issuedAt = Number(reqHandler.getResponse().locals.jwtData?.iat);
        const maxAge = Number(config.PRIVACY.REAUTH_MAX_AGE_SECONDS) || 300;
        return Number.isFinite(issuedAt) && Date.now() / 1000 - issuedAt <= maxAge;
    }

    /**
     * DELETE /privacy/account { password } or { code }: anonymizes the account, erases its data
     * with every module (one transaction), deletes its files and closes its sessions. The logs and
     * the audit are kept, anonymized.
     */
    async deleteAccount(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const userId = this.userId(reqHandler);
            const user: User | null = await this.getRepository().findById(userId, true);
            if (!user) {
                return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
            }
            if (!(await this.reauthenticated(reqHandler, user))) {
                await this.accountLock.registerFailure(userId);
                return httpExec.unauthorizedError(ConstMessagesJson.REAUTHENTICATION_REQUIRED);
            }

            const anonymousId = await this.privacy.deleteAccount(userId);

            // The token of this request stops working at once (the others: sessions_valid_after)
            const authorization = reqHandler.getRequest().headers[ConstGeneral.HEADER_AUTH];
            if (typeof authorization === "string") {
                await blockToken(normalizeToken(authorization), anonymousId);
            }
            // The audit row of the deletion carries the anonymous id, never the old one
            await eventBus.publish("privacy.account_deleted", {
                userId: anonymousId, anonymousId,
                context: { ...eventContextOf(reqHandler.getResponse()), actorId: anonymousId, ipAddress: null },
            });
            // The address is gone from the database now: the last email goes to the one read before
            await sendAccountEmail(user, ConstTemplate.ACCOUNT_DELETED_EMAIL);
            return httpExec.successAction(null, ConstMessagesJson.ACCOUNT_DELETED);
        } catch (error) {
            // The last active super admin (409): nothing was erased
            return answerRuleErrorOrGeneral(httpExec, error, ROLE_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName() });
        }
    }
}
