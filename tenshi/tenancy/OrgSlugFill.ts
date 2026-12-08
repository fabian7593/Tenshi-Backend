import { EntityManager } from "typeorm";
import { stableSlugFor } from "tenshi/tenancy/OrgSlug";

/**
 * Gives a slug to every organization that has none (the ones the commands tenancy:to-multi make with a plain INSERT), oldest first, so
 * the result is always the same. Nothing else changes. Returns how many it filled.
 */
export async function fillMissingSlugs(manager: EntityManager): Promise<number> {
    const missing: Array<{ id: string; name: string }> = (await manager.query(
        "SELECT id, name FROM organizations WHERE slug IS NULL ORDER BY created_date ASC, id ASC")) ?? [];
    if (missing.length === 0) return 0;
    const used: Array<{ slug: string }> = (await manager.query("SELECT slug FROM organizations WHERE slug IS NOT NULL")) ?? [];
    const taken = new Set(used.map(row => String(row.slug)));
    for (const row of missing) {
        const slug = stableSlugFor(String(row.name), String(row.id), taken);
        taken.add(slug);
        await manager.query("UPDATE organizations SET slug = ? WHERE id = ? AND slug IS NULL", [slug, row.id]);
    }
    return missing.length;
}
