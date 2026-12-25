import { DataSource, In, Like, MoreThanOrEqual } from 'typeorm';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Job } from '@TenshiJS/entity/Job';
import { Payment } from '@TenshiJS/entity/Payment';
import { PaymentEvent } from '@TenshiJS/entity/PaymentEvent';
import { Refund } from '@TenshiJS/entity/Refund';
import { Subscription } from '@TenshiJS/entity/Subscription';
import { UsageCounter } from '@TenshiJS/entity/UsageCounter';
import { Consent } from '@TenshiJS/entity/Consent';
import { Document } from '@TenshiJS/entity/Document';
import { AuthTicket } from '@TenshiJS/entity/AuthTicket';
import { TwoFactorRecoveryCode } from '@TenshiJS/entity/TwoFactorRecoveryCode';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { Notification } from '@TenshiJS/entity/Notification';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { AiUsage } from '@TenshiJS/ai/entities/AiUsage';
import { AiConversation } from '@TenshiJS/ai/entities/AiConversation';
import { AiMessage } from '@TenshiJS/ai/entities/AiMessage';
import { WELCOME_NOTIFICATION_CODE } from '@TenshiJS/builtin/notification/subscribers/WelcomeNotificationSubscriber';
import { deleteBillingRecordsOf } from './billing';

/*
    The cleanup of the journey tests (test/e2e/Journey*.e2e.test.ts): a user that goes through the whole
    product leaves rows in many tables. This removes the rows of [userIds] (and, by time, the audit, the
    logs, the sessions and the revoked tokens of the run) and nothing else. The tables are listed here
    once so both journeys clean the same way.
*/

/** Removes everything the journey of [userIds] created, in the order that respects the references. */
export async function eraseJourney(ds: DataSource, userIds: string[], run: string, startedAt: Date): Promise<void> {
    const ids = userIds.length > 0 ? userIds : [''];

    // Payments, subscriptions and billing
    const paymentIds = (await ds.getRepository(Payment).find({ where: { user_id: In(ids) }, select: ['id'] })).map(payment => payment.id);
    if (paymentIds.length > 0) {
        await ds.getRepository(PaymentEvent).delete({ payment_id: In(paymentIds) });
        await ds.getRepository(Refund).delete({ payment_id: In(paymentIds) });
        await ds.query('DELETE FROM payment_proofs WHERE payment_id IN (?)', [paymentIds]);
    }
    await ds.getRepository(PaymentEvent).delete({ provider_event_id: Like(`${run}%`) });
    await ds.getRepository(Payment).delete({ user_id: In(ids) });
    await deleteBillingRecordsOf(ds, ids);
    await ds.getRepository(Subscription).delete({ user_id: In(ids) });
    await ds.getRepository(UsageCounter).delete({ owner_id: In(ids) });

    // Credits: on a new database the module may have never been on, and then the connection does not know its tables
    const wallets = ds.hasMetadata(CreditWallet)
        ? (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(ids) } })).map(wallet => wallet.id) : [];
    if (wallets.length > 0) {
        await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
        await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
        await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
        await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
    }

    // AI, files and RAG
    const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(ids) } });
    if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(conversation => conversation.id)) });
    await ds.getRepository(AiConversation).delete({ user_id: In(ids) });
    await ds.getRepository(AiUsage).delete({ user_id: In(ids) });
    const documents = await ds.getRepository(RagDocument).find({ where: { user_id: In(ids) } });
    if (documents.length > 0) {
        for (const document of documents) await ds.getRepository(Job).delete({ idempotency_key: Like(`rag.ingest:${document.id}:%`) });
        await ds.getRepository(RagChunk).delete({ document_id: In(documents.map(document => document.id)) });
        await ds.getRepository(RagDocument).delete({ id: In(documents.map(document => document.id)) });
    }
    await ds.getRepository(Document).delete({ user_id: In(ids) });

    // Account: consents, 2FA, login tickets, notifications
    for (const repository of [Consent, AuthTicket, TwoFactorRecoveryCode]) {
        await ds.getRepository(repository as any).delete({ user_id: In(ids) });
    }
    await ds.query('DELETE FROM user_notifications WHERE user_receive IN (?)', [ids]);
    await ds.getRepository(Notification).delete({ code: WELCOME_NOTIFICATION_CODE, created_date: MoreThanOrEqual(startedAt) });

    // By time: what the run wrote while it went (jobs, audit, logs, sessions, revoked tokens)
    await ds.getRepository(Job).delete({ created_date: MoreThanOrEqual(startedAt),
        type: In(['event:credits:period-grant', 'payments.process_event', 'billing.charge_renewal', 'webhook.deliver']) });
    await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
    await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
    await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
    await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
    await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
    await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
}
