import { GenericController, RequestHandler } from "@TenshiJS/modules/index";
import { Notification } from "@TenshiJS/entity/Notification";
import { config } from "@TenshiJS/index";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";
import { PreferenceService } from "@TenshiJS/preferences/PreferenceService";
import { sendEmailAndUserNotification } from "@TenshiJS/builtin/notification/utils/NotificationUtils";
import { SHARED_SETTINGS, inheritedSettings, pickVersion, versionLanguage, versionsOf } from "@TenshiJS/builtin/notification/utils/NotificationVersions";
import { isDeclaredNotice, noticeEdit, originalNoticeText, sampleNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { noticeUsers } from "@TenshiJS/builtin/notification/utils/SystemNotice";
import { fieldErrorsData } from "@TenshiJS/errors/FieldErrors";
import { runRequestTransaction } from "@TenshiJS/generics/RequestHandler/RequestTransaction";
import { Language, resolveLanguage } from "@TenshiJS/i18n/Languages";
import { activeLanguages, languageOfUser } from "@TenshiJS/i18n/PersonLanguage";

/** Why a notification request is refused: goes to the client in data.reason, with data.field when a field is to blame. */
export const NOTIFICATION_REFUSALS = [
    "invalid_type", "invalid_language", "version_exists", "code_immutable", "system_notification", "not_editable", "no_original_text",
] as const;
export type NotificationRefusal = typeof NOTIFICATION_REFUSALS[number];

/**
 * The notification templates (table notifications) with the rules of 2.1:
 *  - the type must be one of NOTIFICATIONS.TYPES (create and edit);
 *  - the code never changes after it was created (sending the same code is fine);
 *  - a template has one version per language: adding a code that exists in another language adds a version; the language must be an
 *    active one, and the same code and language twice is a 409. Each person gets its version (see NotificationVersions.ts);
 *  - what is not a text (type, required_send_email, email_template) is the same in every version: an edit changes all of them;
 *  - the notifications of the system (is_system = 1) keep at least one version, their texts can be edited. Deleting the last version
 *    of any other template deletes the template (logically, as always).
 *
 * A notice of the system (customized is not null, 2.1r.2) is sent by the code: the start makes its versions, only its three texts can
 * change, with the variables it has (NoticeTexts.ts), and instead of deleting a version its original text comes back (restore).
 */
export default class NotificationController extends GenericController {

    constructor() {
        super(Notification);
    }

    /** The 400 answer of a refused request (409 when the version exists). */
    private refuse(httpExec: any, reason: NotificationRefusal, field: string | null, message: string) {
        const data = field === null ? { reason } : { reason, field };
        return httpExec.dynamicErrorMessageDirectly(reason === "version_exists" ? ConstStatusJson.CONFLICT : ConstStatusJson.VALIDATIONS, message, data);
    }

    private refuseLanguage(httpExec: any) {
        return this.refuse(httpExec, "invalid_language", "language", "language must be one of: " + activeLanguages().join(", "));
    }

    /** A notice of the code of the project that nobody declared: its text only lives in the code. */
    private refuseUndeclared(httpExec: any, code: string) {
        return this.refuse(httpExec, "not_editable", null, `The text of ${code} comes from the code of the project: declare the notice with declareSystemNotice to change it here`);
    }

    private refuseRepeated(httpExec: any, code: string, language: Language) {
        return this.refuse(httpExec, "version_exists", "language", `The notification ${code} already has a version in ${language}: edit that one`);
    }

    /** The version of [code] in [language] that was deleted, or null: its row still holds the unique (code, language). */
    private async deletedVersion(code: string, language: Language): Promise<Notification | null> {
        return (await this.getRepository().findAll(false, { where: { code, language, is_deleted: true } }, 1, 1))?.[0] ?? null;
    }

    /** Saves a new version. One that was deleted comes back with the new texts (the same row). */
    private async addVersion(version: Notification): Promise<Notification> {
        const deleted = await this.deletedVersion(version.code, version.language as Language);
        if (deleted === null) return await this.getRepository().add(version);
        return await this.getRepository().update(deleted.id, { ...version, is_deleted: false }, false);
    }

    /** Whether [type] is allowed: absent is fine (create uses the default, edit keeps the value). */
    private typeIsInvalid(type: unknown): boolean {
        return type !== undefined && type !== null && !config.NOTIFICATIONS.TYPES.includes(String(type));
    }

    async insert(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().insertService(reqHandler, async (jwtData, httpExec, body) => {
            if (this.typeIsInvalid(body.type)) {
                return this.refuse(httpExec, "invalid_type", "type", "type must be one of: " + config.NOTIFICATIONS.TYPES.join(", "));
            }
            const sent = reqHandler.getRequest().body ?? {};
            const language = versionLanguage(sent.language);
            if (language === null) return this.refuseLanguage(httpExec);
            body.language = language;
            try {
                const versions = (await versionsOf([body.code])).get(body.code) ?? [];
                if (versions.some(version => resolveLanguage(version.language) === language)) return this.refuseRepeated(httpExec, body.code, language);
                if (versions.some(version => version.customized !== null)) {
                    return this.refuse(httpExec, "system_notification", "code", "A notice of the system has a version per active language since the start: edit that one");
                }
                const created = await this.addVersion(versions.length > 0 ? inheritedSettings(body, sent, versions[0]) : body);
                await this.getService().notifyCreated?.(reqHandler, created);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(created), this.codeResponse(reqHandler, ConstHTTPRequest.INSERT_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    async update(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            if (id === null || id === undefined) {
                return httpExec.paramsError();
            }
            const body = reqHandler.getAdapter().entityFromPutBody() as Notification;
            try {
                if (this.typeIsInvalid(body.type)) {
                    return this.refuse(httpExec, "invalid_type", "type", "type must be one of: " + config.NOTIFICATIONS.TYPES.join(", "));
                }
                const current: Notification | null = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (!current) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                if (body.code !== undefined && body.code !== null && body.code !== current.code) {
                    return this.refuse(httpExec, "code_immutable", "code", "The code of a notification cannot change after it was created");
                }
                if (current.customized !== null) return await this.updateNotice(reqHandler, httpExec, current);
                const others = ((await versionsOf([current.code])).get(current.code) ?? []).filter(version => version.id !== current.id);
                if (body.language === undefined || body.language === null || body.language === "") {
                    delete (body as Partial<Notification>).language;
                } else {
                    const language = versionLanguage(body.language);
                    if (language === null) return this.refuseLanguage(httpExec);
                    if (others.some(version => resolveLanguage(version.language) === language)) return this.refuseRepeated(httpExec, current.code, language);
                    body.language = language;
                    if (language !== current.language) await this.freeLanguage(current, language);
                }
                const changed = await this.updateAndNotify(reqHandler, id, body);
                if (!changed?.after) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                const shared = Object.fromEntries(SHARED_SETTINGS.filter(field => body[field] !== undefined).map(field => [field, changed.after[field]]));
                if (Object.keys(shared).length > 0) {
                    for (const version of others) await this.getRepository().update(version.id, shared, true);
                }
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(changed.after), this.codeResponse(reqHandler, ConstHTTPRequest.UPDATE_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /** The edit of [current], a version of a notice of the system: the text of the owner from now on, when it says something else. */
    private async updateNotice(reqHandler: RequestHandler, httpExec: any, current: Notification): Promise<any> {
        if (!isDeclaredNotice(current.code)) return this.refuseUndeclared(httpExec, current.code);
        const { change, errors } = noticeEdit(current, reqHandler.getRequest().body ?? {});
        if (errors.length > 0) {
            return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS,
                "Only the texts of a notice of the system can change, with the variables it has", fieldErrorsData(errors));
        }
        const saved = Object.keys(change).length > 0 ? (await this.updateAndNotify(reqHandler, current.id, change))?.after : current;
        return httpExec.successAction(reqHandler.getAdapter().entityToResponse(saved ?? current), this.codeResponse(reqHandler, ConstHTTPRequest.UPDATE_SUCCESS));
    }

    /** POST /notification/restore?id=: this version of a notice of the system goes out with the text of Tenshi again. */
    async restore(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().updateService(reqHandler, async (jwtData, httpExec, id) => {
            if (id === null || id === undefined) return httpExec.paramsError();
            try {
                const current: Notification | null = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (!current) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                if (current.customized === null) {
                    return this.refuse(httpExec, "no_original_text", null, "Only a notice of the system has an original text: this notification is what somebody wrote");
                }
                if (!isDeclaredNotice(current.code)) return this.refuseUndeclared(httpExec, current.code);
                const saved = current.customized
                    ? (await this.updateAndNotify(reqHandler, current.id, { ...originalNoticeText(current.code, current.language), customized: false }))?.after : current;
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(saved ?? current), this.codeResponse(reqHandler, ConstHTTPRequest.UPDATE_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /** When a deleted version holds [language], it takes the language [current] leaves: (code, language) is unique also for the deleted ones. */
    private async freeLanguage(current: Notification, language: Language): Promise<void> {
        const deleted = await this.deletedVersion(current.code, language);
        if (deleted === null) return;
        const repository = this.getRepository();
        await repository.update(deleted.id, { language: `~${deleted.id}` }, false);
        await repository.update(current.id, { language }, false);
        await repository.update(deleted.id, { language: current.language }, false);
    }

    /** GET /notification/get_by_code?code=&language=: the version in [language] (exactly that one), or without it the one of the default language. */
    async getByCode(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getByCodeService(reqHandler, async (jwtData, httpExec, code) => {
            try {
                const asked = reqHandler.getRequest().query?.language;
                const language = versionLanguage(asked);
                if (language === null) return this.refuseLanguage(httpExec);
                const versions = (await versionsOf([code])).get(code) ?? [];
                const found = asked ? versions.find(version => resolveLanguage(version.language) === language) : pickVersion(versions, language);
                if (!found) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(found), this.codeResponse(reqHandler, ConstHTTPRequest.GET_BY_ID_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /** GET /notification/versions?code=: every version of a template, the oldest first (404 when the code does not exist). */
    async versions(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getByCodeService(reqHandler, async (jwtData, httpExec, code) => {
            try {
                const versions = (await versionsOf([code])).get(code) ?? [];
                if (versions.length === 0) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                return httpExec.successAction(reqHandler.getAdapter().entitiesToResponse(versions), ConstHTTPRequest.GET_ALL_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    /**
     * POST /notification/send_test { code }: sends that notification to the user who calls, on the channels the user has
     * (the email when the notification sends one and the user allows it, and the in-app list), in the version of its language.
     * With { language } it is the version of that language, to see one before anybody gets it. Answers the channels used.
     */
    async sendTest(reqHandler: RequestHandler): Promise<any> {
        return this.getService().updateService(reqHandler, async (jwtData, httpExec) => {
            const code = reqHandler.getRequest().body?.code;
            if (typeof code !== "string" || code.trim() === "") {
                return httpExec.paramsError();
            }
            try {
                const asked = reqHandler.getRequest().body?.language;
                const versions = (await versionsOf([code])).get(code) ?? [];
                const userId = String(jwtData.id);
                let language = await languageOfUser(userId);
                if (asked !== undefined && asked !== null && asked !== "") {
                    const chosen = versionLanguage(asked);
                    if (chosen === null) return this.refuseLanguage(httpExec);
                    language = chosen;
                }
                const notification = asked ? versions.find(version => resolveLanguage(version.language) === language) ?? null : pickVersion(versions, language);
                if (!notification) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                const preferences = new PreferenceService();
                const emailAllowed = await preferences.allowsChannel(userId, notification.code, "email");
                if (notification.customized !== null) {
                    // A notice of the system: the real one with sample data, with the text that goes out today in that language
                    const sample = sampleNotice(notification.code);
                    if (sample === null) return this.refuseUndeclared(httpExec, notification.code);
                    const noticed = await noticeUsers([userId], sample, language);
                    return httpExec.successAction({ code: notification.code, language, channels: [...(emailAllowed ? ["email"] : []), ...(noticed > 0 ? ["in_app"] : [])] },
                        ConstHTTPRequest.INSERT_SUCCESS);
                }
                const stored = await sendEmailAndUserNotification({
                    notification: { code: notification.code }, user_receive: { id: userId }, user_send: null,
                }, {}, language);
                const channels: string[] = [];
                if (notification.required_send_email && emailAllowed) channels.push("email");
                if (stored !== null) channels.push("in_app");
                return httpExec.successAction({ code: notification.code, language: notification.language, channels }, ConstHTTPRequest.INSERT_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        });
    }

    async delete(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().deleteService(reqHandler, async (jwtData, httpExec, id) => {
            try {
                const current: Notification | null = await this.getRepository().findById(id, reqHandler.getLogicalDelete(), reqHandler.getFilters());
                if (current && current.customized !== null) {
                    return this.refuse(httpExec, "system_notification", null, "A notice of the system cannot be deleted: POST /notification/restore puts its original text back");
                }
                if (current && current.is_system && ((await versionsOf([current.code])).get(current.code) ?? []).length < 2) {
                    return this.refuse(httpExec, "system_notification", null, "A notification of the system cannot be deleted: it keeps at least one version");
                }
                const deleted = reqHandler.getLogicalDelete()
                    ? await this.getRepository().logicalRemove(id, reqHandler.getFilters())
                    : await this.getRepository().remove(id, reqHandler.getFilters());
                if (deleted === null || deleted === undefined) {
                    return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                }
                await this.getService().notifyDeleted?.(reqHandler, deleted, reqHandler.getLogicalDelete());
                return httpExec.successAction(reqHandler.getAdapter().entityToResponse(deleted), this.codeResponse(reqHandler, ConstHTTPRequest.DELETE_SUCCESS));
            } catch (error: any) {
                return await httpExec.databaseError(error, jwtUserId(jwtData), reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }
}
