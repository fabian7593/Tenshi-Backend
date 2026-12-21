import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { CreditLedgerEntry } from "@TenshiJS/entity/CreditRecords";
import { CreditError } from "@TenshiJS/credits/CreditErrors";
import { CreditOwner } from "@TenshiJS/credits/CreditOwner";
import { CreditPayer, agencyNameOf, payerOf, sharesAgencyCredits } from "@TenshiJS/credits/CreditPayer";
import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { creditService } from "@TenshiJS/credits/CreditService";
import { monthStartOf } from "@TenshiJS/credits/CreditCaps";

/*
    The two sides of the credits an agency shares with its clients (tenshi/credits/CreditPayer.ts), for the routes of /me/credits:

      the client   reads that its agency pays, whether there are credits left and how much it used itself. Never how many the agency has,
                   never what another client used, and nothing to buy or choose (409 paid_by_agency)
      the agency   reads how much of its credits each client used this month (calendar month, UTC, as the caps), and the name of the client
                   in each row of its movements
*/

/** What a client reads of the credits its agency pays. */
export interface ClientCredits {
    name: string;
    has_credits: boolean;
    used_this_month: number;
}

/** How much of the credits of an agency each client used this month. */
export interface CreditsByClient {
    /** The month ("2026-12", UTC) */
    month: string;
    /** false: every client has its own credits (TENANCY.SUB_ACCOUNT_CREDITS "own", or a platform without agencies) */
    shared: boolean;
    total: number;
    /** What the agency used itself */
    own: number;
    /** The clients that used some, the ones that used more first */
    clients: Array<{ id: string; name: string; used: number }>;
}

/** The refusal of what only who pays the credits may do, in the workspace of a client. */
export function paidByAgency(agency: string): CreditError {
    return new CreditError("paid_by_agency", `${agency} pays the AI credits of this workspace: ask ${agency} for more`).withAgency(agency);
}

export class AgencyCreditService {
    /** The owner that pays what [owner] uses, when it is itself; a client whose agency pays is refused (409 paid_by_agency). */
    async assertPaysItself(owner: CreditOwner): Promise<CreditOwner> {
        const payer = await payerOf(owner);
        if (payer.usedBy !== null) throw paidByAgency(await agencyNameOf(payer.owner.id));
        return owner;
    }

    /** What the client of [payer] reads ([payer.usedBy] is the client). */
    async clientCredits(payer: CreditPayer, now: Date = new Date()): Promise<ClientCredits> {
        const [name, balance, used] = await Promise.all([
            agencyNameOf(payer.owner.id), creditService().balanceOf(payer.owner, now), creditService().repository.usedByClient(payer.usedBy as string, monthStartOf(now)),
        ]);
        return { name, has_credits: balance.available > 0, used_this_month: used };
    }

    /** How much of the credits of [owner] each of its clients used this month. */
    async byClient(owner: CreditOwner, now: Date = new Date()): Promise<CreditsByClient> {
        const wallet = await creditService().repository.findWallet(owner);
        const used = wallet === null ? new Map<string | null, number>() : await creditService().repository.usedByEach(wallet.id, monthStartOf(now));
        const ids = [...used.keys()].filter((id): id is string => id !== null);
        const names = await this.namesOf(ids);
        const clients = ids.map(id => ({ id, name: names.get(id) ?? "", used: used.get(id) as number })).filter(row => row.used > 0)
            .sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));
        return { month: now.toISOString().slice(0, 7), shared: agencyEnabled() && sharesAgencyCredits(), total: [...used.values()].reduce((sum, credits) => sum + credits, 0), own: used.get(null) ?? 0, clients };
    }

    /** client workspace -> its name, for the rows of a page of movements. */
    async clientsOf(rows: Array<Pick<CreditLedgerEntry, "used_by_organization_id">>): Promise<Map<string, string>> {
        return this.namesOf([...new Set(rows.map(row => row.used_by_organization_id).filter((id): id is string => id !== null))]);
    }

    private async namesOf(ids: string[]): Promise<Map<string, string>> {
        if (ids.length === 0) return new Map();
        const rows: Array<{ id: string; name: string }> = await (await Database.getInstance()).query("SELECT id, name FROM organizations WHERE id IN (?)", [ids]);
        return new Map(rows.map(row => [String(row.id), String(row.name)]));
    }
}
