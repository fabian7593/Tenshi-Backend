/*
    Repository of the users: the generic repository plus the lookups by email and by id the auth
    and user routes need.
*/
import { FindOneOptions, GenericRepository } from "@TenshiJS/modules/index";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";

/** The columns of the user the login reads (the password hash and the 2FA and lock state included). */
const LOGIN_COLUMNS: any[] = [
    "id", "card_id", "first_name", "last_name", "bio", "email", "user_name", "phone_number",
    "password", "gender", "birth_date", "country_iso_code", "city_name", "postal_code", "role_code",
    "is_deleted", "is_active_from_email", "account_status", "fail_login_number", "forgot_password_token",
    "active_register_token", "latitude", "longitude", "language", "profile_picture_url", "last_login_at",
    "login_ip_address", "created_date", "updated_date", "verified_at", "locked_until",
    // 2FA and social login (the login decides the second step with them)
    "two_factor_enabled", "two_factor_type", "two_factor_secret", "two_factor_last_step", "has_password",
];

export default class UserRepository extends GenericRepository{

    constructor() {
        super(User);
    }

    /**
     * The account of an email or of a user name (the email first), with the columns the login needs.
     * By default only an account that can log in (active, confirmed, not deleted). With [onlyActive] false a
     * pending, suspended or closed account is found too (never a deleted one): the login uses it to tell
     * the owner of the right password why they cannot enter.
     */
    async getUserByEmail(entity: any, onlyActive: boolean = true): Promise<User | null> {
        await this.ready();

        const status = onlyActive ? { "is_active_from_email": 1, "account_status": AccountStatusEnum.Active } : {};
        const find = (key: "email" | "user_name", value: string) => this.getRepository().findOne({
            where: { [key]: value, "is_deleted": 0, ...status },
            select: LOGIN_COLUMNS,
        } as FindOneOptions);

        const email = entity.email;
        const user_name = entity.user_name;

        let found: User | null = null;
        if (typeof email === "string" && email !== "") {
            found = await find("email", email);
        }
        // A10: never search by an empty user name (accounts without user_name have "" or null)
        if (found == null && typeof user_name === "string" && user_name.trim() !== "") {
            found = await find("user_name", user_name);
        }
        return found;
    }
    /** Whether any account (deleted ones too: the email is unique in the table) has [email], other than [exceptUserId]. */
    async emailInUse(email: string, exceptUserId: string | null = null): Promise<boolean> {
        await this.ready();
        const found = await this.getRepository().findOne({ where: { email }, select: ["id"] });
        return found !== null && found !== undefined && String(found.id) !== String(exceptUserId);
    }

    /** The account whose link of POST /me/email has this hash (see EmailChangeService), or null. */
    async getByPendingEmailTokenHash(hash: string): Promise<User | null> {
        await this.ready();
        return (await this.getRepository().findOne({ where: { pending_email_token_hash: hash, is_deleted: 0 } })) ?? null;
    }

    async getUserByEmailParam(email: string): Promise<User | null> {
        // Only a text: an object in the body must never become a query condition
        if (typeof email !== "string" || email.trim() === "") {
            return null;
        }
        await this.ready();
        try {
            const options: FindOneOptions = { where: { email: email, "is_deleted" : 0} }; 
            const getEntity = await this.getRepository().findOne(options); 
            return getEntity ; 

        } catch (error : any) {
            throw error;
        } 
    }

    /** The tokens signed before [seconds] stop working for the user [userId] (a role change closes its sessions). */
    async markSessionsValidAfter(userId: number | string, seconds: number): Promise<void> {
        await this.ready();
        await this.activeManager().query(
            "UPDATE users SET sessions_valid_after = GREATEST(COALESCE(sessions_valid_after, 0), ?) WHERE id = ?", [seconds, userId]);
    }}

