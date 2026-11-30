import { privacyRegistry } from "@TenshiJS/privacy/PrivacyRegistry";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { randomToken } from "@TenshiJS/security/randomTokens";
import { closeSessionsSignedBefore } from "@TenshiJS/utils/nodeCacheUtils";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { maskSecretsForLog } from "@TenshiJS/utils/httpUtils";

/*
    Export and erasure of the personal data of a user, with the handlers each module registered
    (the privacy handlers each module declares in defineModule, see src/appModules.ts).

    This helps to comply with the right of access and the right to erasure of laws such as Costa
    Rica's Ley 8968 or the GDPR; it does not guarantee compliance by itself.
*/

/** The JSON of GET /privacy/export. */
export interface PrivacyExport {
    generated_at: string;
    user_id: string;
    /** One section per registered handler ("profile", "notifications", "documents"...) */
    sections: Record<string, unknown>;
}

export class PrivacyService {

    /** Everything the modules keep about [userId], read in one transaction (a consistent picture). */
    async exportData(userId: string): Promise<PrivacyExport> {
        const sections: Record<string, unknown> = {};
        await withTransaction(async (manager) => {
            for (const handler of privacyRegistry.list()) {
                if (typeof handler.export === "function") {
                    sections[handler.name] = await handler.export({ userId, manager });
                }
            }
        });
        return { generated_at: new Date().toISOString(), user_id: userId, sections };
    }

    /**
     * Erases (or anonymizes) the data of [userId] with every handler, in ONE transaction: if one
     * fails, nothing is erased and the error is thrown. Returns the anonymous id that replaced the
     * user in what is kept (logs, audit).
     */
    async deleteAccount(userId: string): Promise<string> {
        // Random: it cannot be traced back to the user id (a hash of the id could)
        const anonymousId = `deleted-${randomToken(9)}`;
        const afterCommit: Array<() => Promise<void>> = [];

        await withTransaction(async (manager) => {
            for (const handler of privacyRegistry.list()) {
                if (typeof handler.erase === "function") {
                    await handler.erase({ userId, manager, anonymousId, afterCommit: (task) => afterCommit.push(task) });
                }
            }
        });

        // What a database cannot roll back (files), only after the commit; failures are logged
        for (const task of afterCommit) {
            try {
                await task();
            } catch (error: any) {
                await insertLogBackend("deleteAccount", "PrivacyService",
                    `A task after the deletion of an account failed: ${maskSecretsForLog(String(error?.message ?? error))}`,
                    500, "ERROR", null, null);
            }
        }

        // The sessions of this process too (the database row was updated in the transaction)
        await closeSessionsSignedBefore(userId, Math.floor(Date.now() / 1000) + 1);
        return anonymousId;
    }
}
