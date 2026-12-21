import type { Language } from "@TenshiJS/i18n/Languages";

/*
    Phase 4 (spec 130, d17): "remember that…" in a message of the chat, read by the code in the five languages of Tenshi (no model is
    called), and the parts of the message:

      fact   what the person asks to keep ("I buy bread on Mondays");
      rest   what the message says besides it: the question for the AI, or "" when the whole message only asks to remember. Then the chat
             answers by itself, with a short confirmation (AIChatService).
*/

/** What a message asks to remember. */
export interface MemoryOrder {
    fact: string;
    /** The rest of the message ("" when it only asks to remember) */
    rest: string;
    /** The language the order is written in: the confirmation is written in it */
    language: Language;
}

/** A greeting or a "please" before the order: "Hi, please remember that…" */
const BEFORE = "(?:(?:hi|hello|hey|hola|oye|buenas|buenos\\s+d[ií]as|buenas\\s+(?:tardes|noches)|ol[aá]|oi|bom\\s+dia|boa\\s+(?:tarde|noite)|ok|okay|please|por\\s+favor)[\\s,.!:]+)*";

/*
    Only the explicit forms: "remember when we…" is a question, "remind me…" ("recuérdame…") asks for a reminder. Each pattern captures the
    body (the fact and what comes after it).
*/
const ORDERS: Array<{ language: Language; pattern: RegExp }> = [
    // en: remember that / remember: / remember I… / keep in mind (that) / don't forget (that) / note that / I want you to remember that
    { language: "en", pattern: new RegExp(`^${BEFORE}(?:i(?:'d|\\s+would)?\\s+(?:want|like)\\s+you\\s+to\\s+)?(?:remember(?:\\s+that(?=\\s)(?!\\s+(?:time|day|night|one)\\b)|\\s+this\\s*:|\\s*:|\\s+(?=(?:i|i'm|i've|we|we're|my|our)\\s))|keep\\s+in\\s+mind(?:\\s+that|\\s*:)?|(?:don'?t|do\\s+not)\\s+forget(?:\\s+that|\\s*:)|note\\s+that)\\s*(.+)$`, "is") },
    { language: "en", pattern: /^(?:can|could|will|would)\s+you\s+(?:please\s+)?remember\s+that\s+(.+?)\s*\?*$/is },
    // es: recuerda que / recordá que / recuerde que / acuérdate (de) que / ten en cuenta que / no (te) olvides (de) que / quiero que recuerdes que
    { language: "es", pattern: new RegExp(`^${BEFORE}(?:(?:quiero|necesito|me\\s+gustar[ií]a)\\s+que\\s+(?:recuerdes|te\\s+acuerdes(?:\\s+de)?|recuerde)|recuerda|record[aá]|recuerde|acu[eé]rdate(?:\\s+de)?|(?:ten|tenga|tom[ae])\\s+en\\s+cuenta|ten\\s+presente|memoriza|no\\s+(?:te\\s+)?olvides(?:\\s+de)?)(?:\\s+que|\\s+(?:esto|lo\\s+siguiente)\\s*:|\\s*:)\\s*(.+)$`, "is") },
    { language: "es", pattern: /^¿?\s*(?:puedes|podr[ií]as|puede|podr[ií]a)\s+(?:por\s+favor\s+)?recordar\s+que\s+(.+?)\s*\?*$/is },
    // pt-BR: lembre(-se) (de) que / lembra (de) que / guarde que / não (se) esqueça (de) que / quero que você lembre que
    { language: "pt-BR", pattern: new RegExp(`^${BEFORE}(?:(?:quero|preciso|gostaria)\\s+que\\s+(?:voc[eê]\\s+)?(?:se\\s+)?lembre(?:\\s+de)?|lembre(?:-se)?(?:\\s+de)?|lembra(?:\\s+de)?|guarde|n[aã]o\\s+(?:se\\s+)?esque[cç]a(?:\\s+de)?|tenha\\s+em\\s+mente|leve\\s+em\\s+conta)(?:\\s+que|\\s+(?:isto|isso|o\\s+seguinte)\\s*:|\\s*:)\\s*(.+)$`, "is") },
    { language: "pt-BR", pattern: /^(?:voc[eê]\s+)?(?:pode|poderia)\s+(?:se\s+)?lembrar(?:\s+de)?\s+que\s+(.+?)\s*\?*$/is },
    // zh-CN: 记住 / 请记住 / 记得 …
    { language: "zh-CN", pattern: /^(?:你好[，,。\s]*)?(?:请)?(?:你)?(?:帮我)?(?:记住|记得)(?:一下)?[:：,，、\s]*(.+)$/s },
    // ja: 覚えておいて: … / 覚えて: …
    { language: "ja", pattern: /^覚えて(?:おいて|ください|おいてください)?[:：、,\s]+(.+)$/s },
];

/** The order after the fact: "I buy bread on Mondays, remember that", 「…と覚えておいて」. One sentence only. */
const ORDERS_AFTER: Array<{ language: Language; pattern: RegExp }> = [
    { language: "ja", pattern: /^(.+?)(?:って|と)(?:覚えて(?:おいて|ください|おいてください)?|記憶して(?:おいて|ください)?)[。.!！]*\s*$/s },
    { language: "en", pattern: /^([^?!\n]+?)[,.;:]\s*(?:please\s+)?(?:remember\s+(?:that|this|it)|don'?t\s+forget\s+(?:that|this|it)|keep\s+(?:that|this|it)\s+in\s+mind)(?:,?\s+please)?[.!\s]*$/i },
    { language: "es", pattern: /^([^?¿!\n]+?)[,.;:]\s*(?:por\s+favor[\s,]+)?(?:recu[eé]rdalo|acu[eé]rdate(?:\s+de\s+(?:eso|esto|ello))?|no\s+lo\s+olvides|tenlo\s+(?:en\s+cuenta|presente))(?:,?\s+por\s+favor)?[.!\s]*$/i },
    { language: "pt-BR", pattern: /^([^?!\n]+?)[,.;:]\s*(?:por\s+favor[\s,]+)?(?:lembre-se\s+disso|n[aã]o\s+(?:se\s+)?esque[cç]a\s+disso|guarde\s+isso)(?:,?\s+por\s+favor)?[.!\s]*$/i },
    { language: "zh-CN", pattern: /^([^？?！!\n]+?)[，,。；;]\s*(?:请)?(?:你)?(?:记住|记一下|记得)(?:这一点|这个|了)?[。.!！\s]*$/ },
];

/** What the AI said, or what was talked about: a question about the past, not a fact to keep ("remember that you told me…?"). */
const ABOUT_THE_PAST = /^(?:you\s+(?:said|told)|we\s+(?:talked|spoke|said)|(?:me\s+)?dijiste|me\s+(?:contaste|hablaste)|hablamos|voc[eê]\s+(?:disse|falou)|(?:n[oó]s\s+)?(?:falamos|conversamos))\b/i;

/** The end of a sentence: . ! ? followed by a space or the end, a line break, or 。！？ */
const SENTENCE_END = /[.!?…]+(?=["'”’»)\]]*(?:\s|$))|[。！？\n]/g;

/** Words that end with a period and do not end the sentence, besides one letter alone ("8 a. m.", "J. Smith"). */
const ABBREVIATIONS = new Set(["sr", "sra", "srta", "dr", "dra", "lic", "ud", "uds", "etc", "av", "tel", "núm", "nro", "pág", "aprox", "approx", "mr", "mrs",
    "ms", "vs", "ltda", "cía", "inc", "hrs", "am", "pm", "uu", "ee"]);

/** A question that is only a courtesy and asks nothing: "…, ok?", "¿de acuerdo?" */
const COURTESY_QUESTION = /^[¿\s,]*(?:ok(?:ay|ey)?|okey|right|all\s+right|alright|s[ií]|vale|verdad|de\s+acuerdo|est[aá]\s+bien|entendido|listo|t[aá]|t[aá]\s+bom|certo|tudo\s+bem|combinado|好吗|可以吗|好不好|いい|いいですか|お願いできますか)[\s?？.!]*$/i;

/** Words after the fact that ask nothing: thanks, please, a greeting. */
const COURTESY = /(?:\b(?:thanks?(?:\s+you)?(?:\s+(?:very|so)\s+much|\s+a\s+lot)?|thank\s+you(?:\s+(?:very|so)\s+much)?|please|cheers|ok(?:ay)?|(?:muchas\s+|muchísimas\s+)?gracias|por\s+(?:favor|fa)|porfa(?:vor)?|(?:muito\s+)?obrigad[oa]|valeu)(?![\p{L}])|谢谢(?:你|您)?|多谢|麻烦了|拜托了|ありがとう(?:ございます)?|お願いします|よろしく(?:お願いします)?)/giu;

/**
 * A question or a request that begins inside the sentence of the fact: "…, ¿cuánto cuesta?", "… and tell me…", "，请告诉我…". Only forms that
 * speak to the AI: "I cook and make bread" is one fact.
 */
const ASKS_AFTER = new RegExp([
    "\\s*[,;:.]?\\s*(?:y\\s+|e\\s+|and\\s+)?(?=¿)",
    "[\\s,;]+(?:y|e)(?:\\s+(?:ahora|luego|despu[eé]s|tambi[eé]n))?[\\s,]+(?=(?:dime|dame|d[ií]game|d[eé]me|(?:resp[oó]nd|cont[eé]st|expl[ií]c|mu[eé]str|ens[eé][nñ]|cu[eé]nt|ay[uú]d|h[aá]z|b[uú]sc|calc[uú]l|res[uú]m|escr[ií]b)[ea]?me)(?![\\p{L}]))",
    "[\\s,;]+(?:and|then)(?:\\s+(?:now|then|also))?[\\s,]+(?=(?:please\\s+)?(?:tell\\s+me|show\\s+me|give\\s+me|help\\s+me|let\\s+me\\s+know|answer\\s+me|explain\\s+to\\s+me|can\\s+you|could\\s+you)\\b)",
    "[\\s,;]+e(?:\\s+(?:agora|depois|tamb[eé]m))?[\\s,]+(?=(?:me\\s+(?:diga|mostre|explique|ajude|d[eê]|conte|responda)|(?:diga|mostre|explique|responda|ajude)-me)(?![\\p{L}]))",
    "[，,。;；\\s]*(?:然后|并且|并|再|另外|还有)?[，,\\s]*(?=(?:请)?(?:告诉我|回答我|给我|帮我))",
    "[、。\\s]*(?:それと|そして|あと|それから)[、\\s]*(?=.*(?:教えて|ください|見せて))",
].join("|"), "iu");
/** "… y cuánto cuesta?": only in a sentence that ends as a question */
const QUESTION_AFTER = /[\s,;]+(?:y|e|and)\s+(?=(?:(?:a|de|en|con|por|para)\s+)?(?:cu[aá]nt[oa]s?|cu[aá]l(?:es)?|qu[eé]|c[oó]mo|cu[aá]ndo|d[oó]nde|qui[eé]n|how|what|when|where|who|which|is|are|do|does|quant[oa]s?|qual|quais|como|quando|onde|quem|o\s+que)(?![\p{L}]))/iu;

/**
 * What [message] asks to remember, with the rest of the message ("Remember that I prefer weekly reports. How did we do?" ->
 * fact "I prefer weekly reports", rest "How did we do?"), or null when it asks nothing of the kind. The fact is one sentence.
 */
export function memoryOrderOf(message: string): MemoryOrder | null {
    const text = String(message ?? "").replace(/[\u200b-\u200d\ufeff]/g, "").trim();
    if (text === "") return null;
    for (const { language, pattern } of ORDERS) {
        const match = text.match(pattern);
        if (match) return partsOf(match[1], language);
    }
    for (const { language, pattern } of ORDERS_AFTER) {
        const match = text.match(pattern);
        // Only the sentence next to the order is the fact
        if (match && sentenceEnd(match[1]) === null) return orderOf(match[1], "", language);
    }
    return null;
}

/** The fact and the rest of [body], what comes after the order. */
function partsOf(body: string, language: Language): MemoryOrder | null {
    const end = sentenceEnd(body);
    const sentence = end === null ? body : body.slice(0, end.start);
    const after = end === null ? "" : body.slice(end.stop);
    const asks = sentence.match(ASKS_AFTER);
    if (asks && asks.index !== undefined && asks.index > 0) {
        const rest = body.slice(asks.index + asks[0].length);
        return orderOf(sentence.slice(0, asks.index), rest, language);
    }
    if (end !== null && /[?？]/.test(body.slice(end.start, end.stop))) {
        const joined = sentence.match(QUESTION_AFTER);
        if (joined && joined.index !== undefined && joined.index > 0) return orderOf(sentence.slice(0, joined.index), body.slice(joined.index + joined[0].length), language);
        // "Remember that I buy bread on Mondays, how much is it?": the question is after the last comma. Without one, all of it is a question
        const comma = Math.max(...[",", ";", "，", "、"].map(mark => sentence.lastIndexOf(mark)));
        if (comma < 1) return null;
        const question = sentence.slice(comma + 1).trim();
        return orderOf(sentence.slice(0, comma), COURTESY_QUESTION.test(question) ? after : `${question}${body.slice(end.start)}`, language);
    }
    return orderOf(sentence, after, language);
}

function orderOf(rawFact: string, rawRest: string, language: Language): MemoryOrder | null {
    const fact = clean(rawFact);
    if (fact === "" || !/[\p{L}\p{N}]/u.test(fact) || ABOUT_THE_PAST.test(fact)) return null;
    const rest = rawRest.trim();
    return { fact, rest: asksNothing(rest) ? "" : rest, language };
}

/** One line, without the quotes, the commas nor the courtesies around it ("I buy bread, please" -> "I buy bread"). */
function clean(text: string): string {
    let value = text.replace(/\s+/g, " ").trim();
    let before = "";
    while (value !== before) {
        before = value;
        value = value.replace(/^[\s,:;、，："'“”«»‘’]+|[\s,;:、，；：."'“”«»‘’]+$/gu, "");
        value = value.replace(new RegExp(`(?:[\\s,，、]+)${COURTESY.source}$`, "iu"), "");
    }
    // "at 8 a. m.": the last period is of the word
    return balanced(value.trim()).replace(/(\s|\d)([ap])\.(\s?)m$/i, "$1$2.$3m.");
}

/** A quote taken from only one end goes back: my shop is called "The Moon -> my shop is called "The Moon" */
function balanced(value: string): string {
    for (const [open, close] of [["“", "”"], ["«", "»"], ["‘", "’"]]) {
        if (value.includes(open) && !value.includes(close)) return `${value}${close}`;
    }
    return (value.match(/"/g) ?? []).length % 2 === 1 ? `${value}"` : value;
}

/** Whether [rest] only thanks or greets (also signs and emojis). */
function asksNothing(rest: string): boolean {
    if (COURTESY_QUESTION.test(rest)) return true;
    return !/[\p{L}\p{N}]/u.test(rest.replace(COURTESY, " "));
}

/** Where the first sentence of [text] ends (its sign, from [start] to [stop]), or null when it is one sentence without a sign. */
function sentenceEnd(text: string): { start: number; stop: number } | null {
    for (const match of text.matchAll(SENTENCE_END)) {
        const start = match.index;
        const stop = start + match[0].length;
        if (match[0] === "." && !endsAt(text, start, stop)) continue;
        return { start, stop };
    }
    return null;
}

/** Whether the period at [start] ends the sentence: not the one of an abbreviation, unless a new sentence begins after it. */
function endsAt(text: string, start: number, stop: number): boolean {
    const word = text.slice(0, start).match(/[\p{L}]+$/u)?.[0] ?? "";
    const short = word.length === 1 || ABBREVIATIONS.has(word.toLowerCase());
    if (!short) return true;
    const next = text.slice(stop).trimStart();
    if (next === "" || /^[¿¡]/.test(next)) return true;
    // "at 8 a. m. How much…" ends; "with Dr. Smith" and "J. Smith" do not
    return /^\p{Lu}/u.test(next) && (word === word.toLowerCase() && (word.length === 1 || word === "am" || word === "pm" || word === "etc" || word === "hrs"));
}
