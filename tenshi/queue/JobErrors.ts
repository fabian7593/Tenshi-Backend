/**
 * Throw it from a job handler when trying again cannot help (the row the job is about was deleted,
 * the payload is invalid...): the job goes to "dead" at once instead of using its other attempts.
 *
 *     queue.register("invoice.send", async ({ invoiceId }) => {
 *         const invoice = await invoices.findById(invoiceId);
 *         if (!invoice) throw new PermanentJobError(`invoice ${invoiceId} does not exist`);
 *         ...
 *     });
 *
 * Any other error is retried with backoff until QUEUE.MAX_ATTEMPTS (or the job's own max_attempts).
 */
export class PermanentJobError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentJobError";
    }
}
