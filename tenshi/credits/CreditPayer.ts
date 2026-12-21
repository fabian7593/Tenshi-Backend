import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { coveringAgencyOf } from "tenshi/tenancy/AgencyAccess";
import { CreditOwner, creditOwnerOf, organizationOwner } from "tenshi/credits/CreditOwner";
import { CreditError } from "tenshi/credits/CreditErrors";

/*
    Who PAYS the credits a call uses. Almost always the owner itself (CreditOwner.ts). The exception is a client workspace its agency
    pays for (billing_mode "parent", not handed over): with TENANCY.SUB_ACCOUNT_CREDITS "shared", the default, everything the client uses
    is taken from the wallet of the agency, in the same transaction and with the same lock as what the agency uses itself.

        payer = { owner: the agency, usedBy: the client }      the client of an agency
        payer = { owner: the company, usedBy: null }           everybody else

    [usedBy] is written in the reservation and in the ledger, so the agency sees how much each client used. The rest goes by the wallet of
    the reservation: what is released or not used goes back where it came from, even when the workspace was handed over meanwhile.

    A client never sees the money of its agency: it is told that the agency pays, how much the client itself used, and whether there are
    credits left. Its wallet of its own (what it bought before, or what the platform gave it) stays untouched, for the day it pays for itself.

    With "own" every workspace has its own wallet, as if it had no agency: it uses and buys its own credits.
*/

export interface CreditPayer {
    /** Whose wallet pays */
    owner: CreditOwner;
    /** The client workspace that uses the credits of its agency; null: the owner uses its own */
    usedBy: string | null;
}

/** Whether the clients an agency pays for use the credits of the agency (TENANCY.SUB_ACCOUNT_CREDITS). */
export function sharesAgencyCredits(): boolean {
    return ConfigManager.getInstance().getConfig().TENANCY.SUB_ACCOUNT_CREDITS !== "own";
}

/** Who pays what [owner] uses. */
export async function payerOf(owner: CreditOwner): Promise<CreditPayer> {
    const agency = owner.type === "organization" && sharesAgencyCredits() ? await coveringAgencyOf(owner.id) : null;
    return agency === null ? { owner, usedBy: null } : { owner: organizationOwner(agency), usedBy: owner.id };
}

/** Who pays what [userId] does now, or null for a call of the system (see creditOwnerOf). */
export async function creditPayerOf(userId: string | null): Promise<CreditPayer | null> {
    const owner = creditOwnerOf(userId);
    return owner === null ? null : payerOf(owner);
}

/** The name of the agency [agencyId], which its clients read ("The credits are paid by ..."). */
export async function agencyNameOf(agencyId: string): Promise<string> {
    const rows: Array<{ name: string }> = await (await Database.getInstance()).query("SELECT name FROM organizations WHERE id = ? LIMIT 1", [agencyId]);
    return String(rows[0]?.name ?? "");
}

/** The refusals of a wallet that say something of its money: its credits ran out, its cap is used up, or a charge of it failed. */
function isAboutTheWallet(error: CreditError): boolean {
    return error.code === "insufficient_credits" || error.code === "payment_failed" || (error.code === "cap_reached" && error.cap?.cap === "wallet");
}

/**
 * What a client is told when the wallet of its agency refused a call: to ask the agency, with none of its numbers and nothing to buy.
 * Any other error is answered as it is (the cap of a person of the agency is about that person).
 */
export async function clientRefusal(error: unknown, agencyId: string): Promise<unknown> {
    if (!(error instanceof CreditError) || !isAboutTheWallet(error)) return error;
    return noCreditsOfAgency(await agencyNameOf(agencyId));
}

/** The 402 of a client whose agency has no credits left. */
export function noCreditsOfAgency(agency: string): CreditError {
    return new CreditError("insufficient_credits", `${agency} pays the AI credits of this workspace and there are not enough left: ask ${agency} for more`)
        .withAgency(agency);
}
