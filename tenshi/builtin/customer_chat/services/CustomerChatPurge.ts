import { config } from "@TenshiJS/index";
import { customerChatStore } from "@TenshiJS/builtin/customer_chat/services/CustomerChatStore";

/** The daily job tenshi:purge-customer-chat: the conversations older than CUSTOMER_CHAT.KEEP_DAYS go (0: they stay). */
export async function purgeCustomerChat(): Promise<number> {
    const days = config.CUSTOMER_CHAT.KEEP_DAYS;
    if (!(days > 0)) return 0;
    return customerChatStore().purgeOlderThan(days);
}
