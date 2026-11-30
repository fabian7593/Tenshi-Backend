/*
    Validation lists of the user notification routes: the required body fields.
*/

import { Request  } from "@TenshiJS/modules/index";
export const requiredBodyList = (req: Request): string[] => {
    return [
        req.body.user_receive_id, 
        req.body.notification_code
    ];
}

