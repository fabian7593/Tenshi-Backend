/*
    Repository of the users: the generic repository plus the lookups by email and by id the auth
    and user routes need.
*/
import { FindOneOptions, GenericRepository } from "@TenshiJS/modules/index";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";

export default class UserRepository extends GenericRepository{

    constructor() {
        super(User);
    }

    async getUserByEmail(entity: any): Promise<User | null> {
        await this.ready();

        try {
            const user : User = entity;
            const email = user.email;
            const user_name = user.user_name;

            let getEntity : User | null = null;

            if(typeof email === "string" && email !== ""){
                //find by user and password
                const options: 
                FindOneOptions = { 
                    where: { 
                        email: email, 
                        "is_deleted" : 0, 
                        "is_active_from_email": 1, 
                        "account_status" : AccountStatusEnum.Active
                    },
                    select: [
                        "id",
                        "card_id",
                        "first_name",
                        "last_name",
                        "bio",
                        "email",
                        "user_name",
                        "phone_number",
                        "password", // Incluye password explícitamente
                        "gender",
                        "birth_date",
                        "country_iso_code",
                        "city_name",
                        "postal_code",
                        "role_code",
                        "is_deleted",
                        "is_active_from_email",
                        "account_status",
                        "fail_login_number",
                        "forgot_password_token",
                        "active_register_token",
                        "latitude",
                        "longitude",
                        "language",
                        "profile_picture_url",
                        "last_login_at",
                        "login_ip_address",
                        "created_date",
                        "updated_date",
                        "verified_at",
                        "locked_until",
                        // 2FA and social login (the login decides the second step with them)
                        "two_factor_enabled",
                        "two_factor_type",
                        "two_factor_secret",
                        "two_factor_last_step",
                        "has_password",
                      ],
                }; 
                const getEntityEmail : User = await this.getRepository().findOne(options); 
                getEntity = getEntityEmail;
            }
            
            if(getEntity == null){
                // A10: never search by an empty user name (accounts without user_name have "" or null)
                if(typeof user_name === "string" && user_name.trim() !== ""){
                    const options: 
                    FindOneOptions = { 
                        where: { 
                            user_name: user_name, 
                            "is_deleted" : 0, 
                            "is_active_from_email": 1, 
                            "account_status" : AccountStatusEnum.Active
                        },
                        select: [
                            "id",
                            "card_id",
                            "first_name",
                            "last_name",
                            "bio",
                            "email",
                            "user_name",
                            "phone_number",
                            "password", // Incluye password explícitamente
                            "gender",
                            "birth_date",
                            "country_iso_code",
                            "city_name",
                            "postal_code",
                            "role_code",
                            "is_deleted",
                            "is_active_from_email",
                            "account_status",
                            "fail_login_number",
                            "forgot_password_token",
                            "active_register_token",
                            "latitude",
                            "longitude",
                            "language",
                            "profile_picture_url",
                            "last_login_at",
                            "login_ip_address",
                            "created_date",
                            "updated_date",
                            "verified_at",
                        "locked_until",
                        // 2FA and social login (the login decides the second step with them)
                        "two_factor_enabled",
                        "two_factor_type",
                        "two_factor_secret",
                        "two_factor_last_step",
                        "has_password",
                          ],
                    }; 
                    getEntity = await this.getRepository().findOne(options); 
                }
            }

            return getEntity ; 

        } catch (error : any) {
            throw error;
        } 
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

