import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { Schedule } from "@TenshiJS/entity/Schedule";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { readScheduleInput } from "@TenshiJS/builtin/schedules/dtos/ScheduleDTO";
import { scheduleService } from "@TenshiJS/builtin/schedules/services/ScheduleService";
import { SCHEDULE_RULES, ScheduleError } from "@TenshiJS/builtin/schedules/utils/ScheduleErrors";

/** 3.1.26: the schedules of each person. */
export default class ScheduleController extends ActionController {

    constructor() {
        super(Schedule);
    }

    private answer(reqHandler: RequestHandler, work: (viewer: RequestViewer, id: string) => Promise<unknown>, message: string = ConstHTTPRequest.GET_BY_ID_SUCCESS): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction(await work(viewer, String(reqHandler.getRequest().params.id ?? "")), message));
    }

    /** GET /schedules */
    getSchedules(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => scheduleService().view(viewer));
    }

    /** GET /schedules/:id */
    getSchedule(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => scheduleService().one(viewer, id));
    }

    /** POST /schedules { kind, target_id, options?, frequency, days?, time, time_zone, max_credits?, email? } */
    addSchedule(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const schedule = await scheduleService().create(viewer, readScheduleInput(reqHandler.getRequest().body));
            await this.audit(reqHandler, "schedule.created", schedule);
            return schedule;
        }, ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** PUT /schedules/:id */
    putSchedule(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async (viewer, id) => {
            const schedule = await scheduleService().update(viewer, id, readScheduleInput(reqHandler.getRequest().body));
            await this.audit(reqHandler, "schedule.updated", schedule);
            return schedule;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** PUT /schedules/:id/active { active } */
    putActive(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => {
            const active = reqHandler.getRequest().body?.active;
            if (typeof active !== "boolean") throw ScheduleError.invalid('"active" must be true or false', "active", active === undefined ? "required" : "invalid");
            return scheduleService().turn(viewer, id, active);
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** DELETE /schedules/:id */
    deleteSchedule(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async (viewer, id) => {
            await this.audit(reqHandler, "schedule.deleted", await scheduleService().remove(viewer, id));
            return { id, deleted: true };
        }, ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** POST /schedules/:id/run */
    runNow(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => scheduleService().runNow(viewer, id), ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /schedules/:id/runs */
    getRuns(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => scheduleService().history(viewer, id));
    }

    /** What runs by itself is audited (what and when, never the values the person wrote). */
    private async audit(reqHandler: RequestHandler, action: string, schedule: { id: string; kind: string; title: string; frequency?: string; time?: string; time_zone?: string; max_credits?: number | null }): Promise<void> {
        const { id, ...changes } = schedule;
        await recordAudit({
            action, entity: "schedule", entityId: id, context: eventContextOf(reqHandler.getResponse()),
            changes: Object.fromEntries(["kind", "title", "frequency", "time", "time_zone", "max_credits"].filter(name => name in changes).map(name => [name, changes[name as keyof typeof changes]])),
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, SCHEDULE_RULES);
    }
}
