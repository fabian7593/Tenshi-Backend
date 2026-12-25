import { randomUUID } from "crypto";
import ConfigManager from "tenshi/config/ConfigManager";
import { Payment } from "tenshi/entity/Payment";
import { PaymentProof } from "tenshi/entity/PaymentProof";
import { eventBus } from "tenshi/events/EventBus";
import { EventContext } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { getFileStorage } from "tenshi/services/FileStorage/FileStorageFactory";
import { FileDownload, safeFileName } from "tenshi/services/FileStorage/IFileStorage";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentProofRepository } from "tenshi/payments/PaymentRecordsRepository";
import { PaymentService, PaymentViewer, paymentEvent } from "tenshi/payments/PaymentService";
import { PROOF_CONTENT_TYPES } from "tenshi/payments/ProofTypes";

/*
    The manual payments (SINPE Movil, bank transfer): the customer uploads the receipt and an admin
    approves or rejects the payment.

      - the receipt is kept in the FileStorage of FILE_STORAGE (a local folder outside any public
        folder, or S3), under payment-proofs/<payment id>/..., and is only read through the routes
        (the owner and the admin);
      - only PNG, JPEG, WEBP or PDF, up to PAYMENTS.PROOF_MAX_MB;
      - approve: the payment succeeds (and its plan starts) through PaymentService.applyStatus;
        reject: it fails, with the reason the admin wrote.
*/

/** The kinds of receipt accepted. */
export { PROOF_CONTENT_TYPES };

/** An uploaded file (what multer gives). */
export interface UploadedProof {
    buffer: Buffer;
    originalname: string;
    mimetype: string;
    size: number;
}

/**
 * Where a receipt is kept. A UUID and not a base64url token: a token starts with "-" one time in 64, and the storage
 * refuses a part of a key that starts so (assertSafeKey), so that upload answered 500.
 */
export function proofKeyOf(paymentId: number, fileName: string): string {
    return `payment-proofs/${paymentId}/${randomUUID()}-${fileName}`;
}

export class ManualPaymentService {
    constructor(private readonly service: PaymentService, private readonly proofs: PaymentProofRepository = new PaymentProofRepository()) {}

    /** The payment of [id] when it is a manual payment still waiting. */
    private async waitingManual(payment: Payment): Promise<Payment> {
        if (payment.flow !== "manual") {
            throw new PaymentError("flow_not_supported", "Only manual payments (SINPE Movil, bank transfer) take a receipt and an admin decision");
        }
        if (payment.status !== "pending") {
            throw new PaymentError("invalid_transition", `The payment is ${payment.status}: it no longer takes receipts or decisions`);
        }
        return payment;
    }

    /** The customer uploads the receipt of its manual payment; who may approve it is told (payment.proof_uploaded). */
    async uploadProof(viewer: PaymentViewer, paymentId: number, file: UploadedProof | null | undefined,
                      context: EventContext = systemContext()): Promise<PaymentProof> {
        const payment = await this.waitingManual(await this.service.get(viewer, paymentId));
        const maxBytes = ConfigManager.getInstance().getConfig().PAYMENTS.PROOF_MAX_MB * 1024 * 1024;
        if (!file || !Buffer.isBuffer(file.buffer) || file.size <= 0 || file.size > maxBytes || !PROOF_CONTENT_TYPES.includes(file.mimetype)) {
            throw new PaymentError("invalid_request",
                `Upload one receipt in the field "file": ${PROOF_CONTENT_TYPES.join(", ")}, at most ${maxBytes / 1024 / 1024} MB (PAYMENTS.PROOF_MAX_MB)`);
        }
        const name = safeFileName(file.originalname);
        const key = proofKeyOf(payment.id, name);
        await getFileStorage().save(key, file.buffer, { contentType: file.mimetype, isPublic: false });
        const first = (await this.proofs.forPayment(payment.id)).length === 0;
        const proof = await this.proofs.saveProof({
            payment_id: payment.id, user_id: payment.user_id, file_key: key, file_name: name, content_type: file.mimetype,
            size: file.size, status: "submitted", reviewed_by: null, review_note: null, reviewed_at: null, created_date: new Date(),
        });
        await eventBus.publish("payment.proof_uploaded", { ...paymentEvent(payment, context), proofId: proof.id, first });
        return proof;
    }

    /**
     * An admin confirms the money arrived: the payment succeeds (and its plan starts). The payment row
     * is locked while the receipts are reviewed and the state changes, all in one transaction: two
     * admins at the same time never confirm it twice, and an approval and a rejection never mix (the
     * second one finds it is no longer pending).
     */
    async approve(adminId: string, paymentId: number, note: string | null, context: EventContext = systemContext()): Promise<Payment> {
        return this.decide(adminId, paymentId, "approved", note, { status: "succeeded" }, context);
    }

    /** An admin says the money did not arrive (or the receipt is wrong): the payment fails (same locking as approve). */
    async reject(adminId: string, paymentId: number, reason: string | null, context: EventContext = systemContext()): Promise<Payment> {
        return this.decide(adminId, paymentId, "rejected", reason, { status: "failed", failureReason: reason ? `rejected: ${reason}` : "rejected" }, context);
    }

    private async decide(adminId: string, paymentId: number, review: "approved" | "rejected", note: string | null,
                         state: { status: "succeeded" | "failed"; failureReason?: string }, context: EventContext): Promise<Payment> {
        // The platform decides without being inside any company, and what the payment bought (a plan, a renewal, a change) is of the company that
        // pays: everything runs in that company, as the webhooks do. Who may decide is checked by the route (payment_review)
        const asked = await withoutTenant("manual payment review", () => this.service.payments.findPayment(paymentId));
        if (!asked) throw new PaymentError("not_found", "The payment does not exist");
        return runWithTenant(asked.organization_id ?? null, () => withTransaction(async (manager) => {
            const locked = await this.service.payments.lockPayment(paymentId, manager);
            if (!locked) throw new PaymentError("not_found", "The payment does not exist");
            const payment = await this.waitingManual(locked);
            await this.proofs.review(payment.id, review, adminId, note, manager);
            // Inside the same transaction (a savepoint of it); its events wait for the commit
            return (await this.service.applyStatus(payment.id, state, context)).payment;
        }));
    }

    async proofsOf(viewer: PaymentViewer, paymentId: number): Promise<PaymentProof[]> {
        const payment = await this.service.get(viewer, paymentId);
        return this.proofs.forPayment(payment.id);
    }

    /** The file of a receipt (the owner or an admin). */
    async proofFile(viewer: PaymentViewer, paymentId: number, proofId: number): Promise<{ proof: PaymentProof; file: FileDownload }> {
        const payment = await this.service.get(viewer, paymentId);
        const proof = await this.proofs.findProof(proofId);
        const file = proof && proof.payment_id === payment.id ? await getFileStorage().read(proof.file_key) : null;
        if (!proof || !file) throw new PaymentError("not_found", "The receipt does not exist");
        return { proof, file };
    }
}
