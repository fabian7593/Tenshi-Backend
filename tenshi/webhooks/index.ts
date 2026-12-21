import ConfigManager from "tenshi/config/ConfigManager";
import { jobQueue, JobQueue } from "tenshi/queue/JobQueue";
import { eventBus, EventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { WebhookDeliveryJob } from "tenshi/webhooks/WebhookDeliveryJob";
import { WebhookDeliveryRepository } from "tenshi/webhooks/WebhookDeliveryRepository";
import { WEBHOOK_DELIVER_JOB, subscribeWebhookDispatcher } from "tenshi/webhooks/WebhookDispatcher";
import { registerTaskKind, TaskOutcome } from "tenshi/queue/TaskKinds";
import { Job } from "tenshi/entity/Job";

/*
    Outgoing webhooks: signed HTTP calls to the endpoints the users register, for the events of
    WEBHOOKS.EVENTS. See WebhookDispatcher (event -> deliveries), WebhookDeliveryJob (one delivery,
    through the queue), SsrfGuard (which addresses can be called), WebhookSignature (Tenshi-Signature
    and verifyWebhookSignature for the receivers) and WebhookService (what the routes do).
*/

export { verifyWebhookSignature, signWebhook, WEBHOOK_SIGNATURE_HEADER } from "tenshi/webhooks/WebhookSignature";
export { WebhookService, WebhookError } from "tenshi/webhooks/WebhookService";
export type { WebhookViewer } from "tenshi/webhooks/WebhookService";
// Phase 4: an application describes its own events for the catalog (GET /webhooks/events)
export { declareWebhookEvent, declareWebhookGroup } from "tenshi/webhooks/WebhookCatalog";
export type { WebhookEventDefinition } from "tenshi/webhooks/WebhookCatalog";

/**
 * The handler of the job "webhook.deliver" and the dispatcher on the event bus. Safe to call more
 * than once (the handler and the subscribers have fixed names).
 */
export function registerWebhooks(queue: Pick<JobQueue, "register"> = jobQueue,
                                 bus: Pick<EventBus<TenshiEventMap>, "on" | "off"> = eventBus): void {
    registerWebhookJobs(queue);
    subscribeWebhookDispatcher(undefined, bus);
}

/** The handler of the job "webhook.deliver" (the module webhooks registers it through its queue). */
export function registerWebhookJobs(queue: Pick<JobQueue, "register"> = jobQueue): void {
    const job = new WebhookDeliveryJob();
    queue.register(WEBHOOK_DELIVER_JOB, (payload, context) => job.run(payload, context), { queue: "webhooks" });
    // A delivery its destination canceled (paused or deleted) reads "canceled" on the screen of the tasks, not "done"
    registerTaskKind(WEBHOOK_DELIVER_JOB, { kind: "task", outcome: (ended, payload) => deliveryOutcome(ended, payload) });
}

/** What a job "webhook.deliver" really did: canceled when its destination was paused or deleted, so nothing was sent. */
export async function deliveryOutcome(job: Pick<Job, "status">, payload: unknown,
                                      repository: Pick<WebhookDeliveryRepository, "findDelivery"> = new WebhookDeliveryRepository()): Promise<TaskOutcome> {
    const id = Number((payload as { deliveryId?: unknown } | null)?.deliveryId);
    // Only a job that ended well may hide a canceled delivery (one query per such job of a list)
    if (job.status !== "succeeded" || !Number.isInteger(id)) return {};
    return (await repository.findDelivery(id))?.status === "canceled" ? { state: "canceled" } : {};
}

export { subscribeWebhookDispatcher };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes the deliveries older than WEBHOOKS.RETENTION_DAYS (0 = keep them). The daily job calls it. */
export async function purgeOldWebhookDeliveries(now: Date = new Date(), repository: WebhookDeliveryRepository = new WebhookDeliveryRepository()): Promise<number> {
    const days = ConfigManager.getInstance().getConfig().WEBHOOKS.RETENTION_DAYS;
    if (!(days > 0)) return 0;
    return repository.purgeBefore(new Date(now.getTime() - days * DAY_MS));
}
