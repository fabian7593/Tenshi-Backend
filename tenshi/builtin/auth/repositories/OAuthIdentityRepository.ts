import { GenericRepository } from "@TenshiJS/modules/index";
import { OAuthIdentity } from "@TenshiJS/entity/OAuthIdentity";
import { OAuthProfile } from "@TenshiJS/oauth/providers/IOAuthProvider";

/** The accounts of login providers linked to the users (table oauth_identities). */
export default class OAuthIdentityRepository extends GenericRepository {

    constructor() {
        super(OAuthIdentity);
    }

    /** The identity of a person at a provider, whoever it belongs to. */
    async findByProviderSubject(provider: string, subject: string): Promise<OAuthIdentity | null> {
        await this.ready();
        return this.getRepository().findOne({ where: { provider, subject } });
    }

    /** The identities of [userId], the oldest first. */
    async listForUser(userId: string): Promise<OAuthIdentity[]> {
        await this.ready();
        return this.getRepository().find({ where: { user_id: userId }, order: { created_date: "ASC", id: "ASC" } });
    }

    /** Links the person of [profile] to [userId]. */
    async link(userId: string, profile: OAuthProfile): Promise<OAuthIdentity> {
        const now = new Date();
        return this.add({
            provider: profile.provider,
            subject: profile.subject,
            user_id: userId,
            email: profile.email,
            email_verified: profile.emailVerified,
            created_date: now,
            updated_date: now,
            last_login_at: now,
        });
    }

    /** A login with this identity: its last login and the email the provider gave now. */
    async touch(identity: OAuthIdentity, profile: OAuthProfile): Promise<void> {
        await this.update(identity.id, { last_login_at: new Date(), email: profile.email, email_verified: profile.emailVerified }, false);
    }

    /** Removes the identity of [provider] from [userId]. true when there was one. */
    async unlink(userId: string, provider: string): Promise<boolean> {
        await this.ready();
        const result = await this.getRepository().delete({ user_id: userId, provider });
        return Number(result.affected ?? 0) > 0;
    }

    async deleteForUser(userId: string): Promise<void> {
        await this.ready();
        await this.getRepository().delete({ user_id: userId });
    }
}
