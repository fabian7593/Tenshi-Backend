import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";

/** 3.1.25: the dashboards a person made for themselves are theirs; the ones of a company stay, without who changed them. */
export const reportPrivacyHandler: PrivacyHandler = {
    name: "reports",

    async export({ userId, manager }) {
        const dashboards: Array<{ widgets: string }> = await manager.query(
            "SELECT title, description, widgets, created_date, updated_date FROM report_dashboards WHERE scope = 'person' AND user_id = ? ORDER BY id", [userId]);
        return { dashboards: dashboards.map(dashboard => ({ ...dashboard, widgets: JSON.parse(dashboard.widgets) })) };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM report_dashboards WHERE scope = 'person' AND user_id = ?", [userId]);
        await manager.query("UPDATE report_dashboards SET updated_by = NULL WHERE updated_by = ?", [userId]);
    },
};
