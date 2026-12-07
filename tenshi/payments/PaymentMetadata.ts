/** The metadata JSON of a payment as an object (empty when there is none or it is not an object). */
export function parseMetadata(raw: unknown): Record<string, any> {
    if (raw && typeof raw === "object") return raw as Record<string, any>;
    if (typeof raw !== "string" || raw === "") return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}
