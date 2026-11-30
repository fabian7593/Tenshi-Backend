import { EntityManager } from "typeorm";

/*
    The personal data of a user is spread over many modules (the profile, notifications, documents,
    AI conversations, linked providers, consents...). Each module knows its own tables, so each one
    registers a "privacy handler" that can:

      export(context)   answer what it keeps about the user (for GET /privacy/export);
      erase(context)    delete or anonymize it (for DELETE /privacy/account).

        registerPrivacyHandler({
            name: "orders",
            export: async ({ userId, manager }) => manager.getRepository(Order).find({ where: { user_id: userId } }),
            erase: async ({ userId, manager }) => { await manager.getRepository(Order).delete({ user_id: userId }); },
        });

    Every erase() runs inside ONE transaction (the `manager`): if one fails, nothing is erased. Work
    that a database cannot roll back (deleting stored files) goes to afterCommit() and runs only
    after the commit.

    This helps to comply with privacy laws such as Costa Rica's Ley 8968 or the GDPR (right of access
    and right to erasure); it does not guarantee compliance: each application must register every
    table it adds and review what its laws require (what must be kept, for how long).
*/

/** What a handler receives to export. */
export interface PrivacyContext {
    userId: string;
    /** The manager of the transaction: read and write only through it */
    manager: EntityManager;
}

/** What a handler receives to erase. */
export interface ErasureContext extends PrivacyContext {
    /** A random id that replaces the user in what is kept anonymized (logs, audit) */
    anonymousId: string;
    /** Work to do after the commit (delete stored files...). Its errors are logged, never thrown. */
    afterCommit(task: () => Promise<void>): void;
}

export interface PrivacyHandler {
    /** Unique; also the name of the section of the export ("notifications") */
    name: string;
    export?(context: PrivacyContext): Promise<unknown>;
    erase?(context: ErasureContext): Promise<void>;
}

export class PrivacyRegistry {
    private readonly handlers = new Map<string, PrivacyHandler>();

    /** Adds [handler]; one with the same name is replaced (registering twice is harmless). */
    register(handler: PrivacyHandler): void {
        if (!handler || typeof handler.name !== "string" || handler.name.trim() === "") {
            throw new Error("A privacy handler needs a name");
        }
        if (typeof handler.export !== "function" && typeof handler.erase !== "function") {
            throw new Error(`The privacy handler "${handler.name}" needs export(), erase() or both`);
        }
        this.handlers.set(handler.name, handler);
    }

    /** The handlers in the order they were registered. */
    list(): PrivacyHandler[] {
        return [...this.handlers.values()];
    }

    /** Forgets every handler (tests). */
    clear(): void {
        this.handlers.clear();
    }
}

/** The registry of the application. */
export const privacyRegistry = new PrivacyRegistry();

export function registerPrivacyHandler(handler: PrivacyHandler): void {
    privacyRegistry.register(handler);
}
