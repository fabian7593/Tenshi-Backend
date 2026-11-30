/*
    The contract every email transporter implements.
*/
import { IEmailOptions } from "tenshi/services/EmailServices/Interfaces/IEmailOptions";

export interface IEmailTransporter {
    /** "smtp", "resend", "log" or the name of the application's own transporter */
    readonly name?: string;
    /** true when the email was handed to the provider */
    sendMail(options: IEmailOptions): Promise<boolean>;
}
