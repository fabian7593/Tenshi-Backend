/*
    DTO of the notification module: reads a Notification (a template) from the body of a request.
*/
import { Request, IAdapterFromBody } from "@TenshiJS/modules/index";
import { Notification } from '@TenshiJS/builtin/notification/index';
import { isDeclaredNotice, variablesOfNotice } from "@TenshiJS/builtin/notification/utils/NoticeTexts";
import { noticeInUse } from "@TenshiJS/builtin/notification/utils/NoticesInUse";
import { defaultLanguage } from "@TenshiJS/i18n/PersonLanguage";

export default  class NotificationDTO implements IAdapterFromBody{
    req: Request;

    constructor(req: Request) {
        this.req = req;
    }

    /**
     * The entity of the body. Creating: the optional fields get their defaults (the text columns are
     * NOT NULL: an empty text, never null). Editing: only the fields sent are changed (before 2.0 an
     * edit of one field reset required_send_email, the language and the texts to their defaults).
     */
    private getEntity(isCreating: boolean): Notification {
        const body = this.req.body ?? {};
        const entity = new Notification();
        entity.code = body.code;
        entity.type = body.type;
        entity.subject = body.subject;
        entity.email_message = body.email_message;
        entity.notification_message = body.notification_message;
        entity.another_message = body.another_message;
        entity.required_send_email = body.required_send_email;
        entity.email_template = body.email_template;
        entity.action_text = body.action_text;
        entity.action_url = body.action_url;
        entity.language = body.language;
        entity.text_from_email_message_json = body.text_from_email_message_json;
        entity.is_deleted = body.is_deleted;

        if (isCreating) {
            entity.notification_message = entity.notification_message ?? "";
            entity.another_message = entity.another_message ?? "";
            entity.required_send_email = entity.required_send_email ?? false;
            entity.text_from_email_message_json = entity.text_from_email_message_json ?? false;
            entity.email_template = entity.email_template ?? null;
            entity.action_text = entity.action_text ?? null;
            entity.action_url = entity.action_url ?? null;
            // The controller checks it and writes its canonical code
            entity.language = entity.language || defaultLanguage();
            entity.is_deleted = false;
            entity.created_date = new Date();
        } else {
            entity.updated_date = new Date();
        }
        return entity;
    }

    // POST
    entityFromPostBody(): Notification {
        return this.getEntity(true);
    }

    // PUT
    entityFromPutBody(): Notification {
        return this.getEntity(false);
    }

    entityToResponse(entity: Notification) : any{
        // A notice of the system: which text goes out, whether it can be changed and what it may say (NoticeTexts.ts), and whether this SaaS can send it (NoticesInUse.ts)
        const customized = entity.customized ?? null;
        return  {
            id : entity.id,
            code: entity.code,
            type: entity.type,
            subject: entity.subject,
            email_message: entity.email_message,
            notification_message: entity.notification_message,
            another_message: entity.another_message,
            required_send_email: entity.required_send_email,
            email_template: entity.email_template,
            action_text: entity.action_text,
            action_url: entity.action_url,
            language: entity.language,
            text_from_email_message_json: entity.text_from_email_message_json,
            is_system: Boolean(entity.is_system),
            customized,
            editable: customized === null || isDeclaredNotice(entity.code),
            in_use: customized === null || noticeInUse(entity.code),
            variables: customized === null ? [] : variablesOfNotice(entity.code, entity.language),
            created_date: entity.created_date
        };
    }

    entitiesToResponse(entities: Notification[] | null): any {
        const response: any[] = [];

        if(entities != null){
            for (const entity of entities) {
                response.push(this.entityToResponse(entity));
            }
        }

        return response;
    }
}
