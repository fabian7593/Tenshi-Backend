/*
    3.1.23: a model that uses the application may say "I invited ana@example.com" without calling the tool that invites
    (small models copy their last answer; big ones do it now and then). Nothing was changed, but the person believes it.

    The tool loop checks every final answer: when it says that something was done and no tool changed anything, the model
    is told so and answers again, once (ToolLoop.ts). If it still says it, the answer is marked (unconfirmed) and the
    screen says that nothing was changed.

    It is found by the words of the five languages of Tenshi, without another model. A false alarm costs one more answer,
    never a wrong change.
*/

/** What an application does, as the end of "I have ..." in each language (texts without accents, in lowercase). */
const EN = "invited|added|created|deleted|removed|updated|changed|modified|cancell?ed|sent|scheduled|assigned|saved|approved|rejected|moved|renamed"
    + "|registered|transferred|refunded|paid|published|archived|activated|deactivated|enabled|disabled|booked|uploaded|closed|completed|granted|revoked|printed|set up";
const ES = "(?:invitad|agregad|anadid|cread|eliminad|borrad|quitad|actualizad|cambiad|modificad|cancelad|enviad|programad|agendad|asignad|guardad"
    + "|aprobad|rechazad|movid|renombrad|registrad|transferid|reembolsad|pagad|publicad|archivad|activad|desactivad|reservad|subid|cerrad|completad|realizad|impres|hech)[oa]s?";
const PT = "(?:convidad|adicionad|criad|excluid|removid|apagad|atualizad|alterad|mudad|cancelad|enviad|agendad|atribuid|salv|aprovad|rejeitad|movid"
    + "|renomead|registrad|transferid|reembolsad|pag|publicad|arquivad|ativad|desativad|reservad|fechad|concluid|realizad|impress|feit)[oa]s?";
const JA = "招待|追加|作成|削除|更新|変更|キャンセル|送信|登録|設定|保存|承認|却下|予約|割り当て|移動|公開|返金|支払|取り消";
const ZH = "邀请|添加|创建|删除|移除|更新|更改|修改|取消|发送|保存|设置|批准|拒绝|安排|分配|移动|发布|归档|退款|支付|预订|关闭|完成";
const FILLERS = "(?:\\s+(?:just|already|now|also|successfully|ya|tambien|correctamente|exitosamente|ja|tambem|com sucesso))*";

/** The person who answers did it: counts whatever the request was. */
const BY_THE_MODEL = [
    new RegExp(`\\b(?:i|we)(?:['’]ve|\\s+have)?${FILLERS}\\s+(?:${EN})\\b`),
    new RegExp(`\\b(?:he|hemos)${FILLERS}\\s+(?:${ES})\\b`),
    new RegExp(`\\bse\\s+(?:ha|han)${FILLERS}\\s+(?:${ES})\\b`),
    new RegExp("\\b(?:convidei|adicionei|criei|exclui|removi|apaguei|atualizei|alterei|mudei|cancelei|enviei|agendei|atribui|salvei|aprovei|rejeitei"
        + "|movi|renomeei|registrei|transferi|reembolsei|paguei|publiquei|arquivei|ativei|desativei|reservei|fechei|conclui|realizei)\\b"),
    new RegExp(`(?:${JA})(?:を|が)?(?:完了)?(?:し|され|いたし|致し)(?:ました|ております|ています)`),
    new RegExp(`(?:我|我们)?(?:已经|已|成功)(?:成功)?(?:地)?(?:将|把|为|向|给)?[^。！？!?\\n]{0,40}(?:${ZH})`),
];
/** The preterite of Spanish ("invité", "creé"): with its accent, because without it, it is another tense. */
const SPANISH_PRETERITE = new RegExp("(?:^|[^\\p{L}])(?:invité|agregué|añadí|creé|eliminé|borré|quité|actualicé|cambié|modifiqué|cancelé|envié|programé|agendé|asigné|guardé"
    + "|aprobé|rechacé|moví|renombré|registré|transferí|reembolsé|pagué|publiqué|archivé|activé|desactivé|reservé|cerré|completé|realicé)(?!\\p{L})", "u");
/** Something was done: only an answer to an order says so; to a question, it tells what is in the application. */
const PASSIVE = [
    new RegExp(`\\b(?:has|have)${FILLERS}\\s+been${FILLERS}\\s+(?:${EN})\\b`),
    new RegExp(`\\b(?:is|are|was|were)\\s+(?:now|successfully)${FILLERS}\\s+(?:${EN})\\b`),
    new RegExp(`\\b(?:ha|han)\\s+sido${FILLERS}\\s+(?:${ES})\\b`),
    new RegExp(`\\b(?:fue|fueron|ya esta|ya estan|quedo|quedaron)${FILLERS}\\s+(?:${ES})\\b`),
    new RegExp(`\\b(?:foi|foram|ja esta|ja estao)${FILLERS}\\s+(?:${PT})\\b`),
];
/** "No he invitado", "I have not invited" (the last one never matches: the "not" is in the middle). */
const DENIED = /(?:^|[^\p{L}])(?:no|not|nao|never|nunca|aun no|todavia no|ni|sin|without|until|cuando|when|once|if|si|una vez que)\s+(?:\p{L}+\s+){0,2}$/u;

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function says(text: string, pattern: RegExp): boolean {
    for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags.includes("u") ? "gu" : "g"))) {
        if (!DENIED.test(plain(text.slice(Math.max(0, match.index - 40), match.index + (/^[^\p{L}]/u.test(match[0]) ? 1 : 0))))) return true;
    }
    return false;
}

/** Whether [answer] says that something was changed in the application ([request]: what the person asked). */
export function claimsAChange(answer: string, request: string): boolean {
    const raw = String(answer ?? "").normalize("NFC").toLowerCase();
    // The characters of Japanese lose their marks (が) without the accents: they are looked for in the text as it came
    const text = plain(raw);
    if (BY_THE_MODEL.some(pattern => says(text, pattern) || says(raw, pattern)) || says(raw, SPANISH_PRETERITE)) return true;
    return !/[?¿？]/.test(String(request ?? "")) && PASSIVE.some(pattern => says(text, pattern));
}

/** What the model is told when its answer says something nobody did. */
export const NOTHING_WAS_DONE = "(Note of the application, not of the person.) Your answer says that something was done, but you called no tool that "
    + "changes the application, so nothing was done. If the person asked for it, call its tool now with the exact values. If it was done before in this "
    + "conversation, say that. If you cannot do it, say that it was not done. Do not mention this note.";
