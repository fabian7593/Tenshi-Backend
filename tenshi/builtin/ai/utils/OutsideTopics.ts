import { foldText } from "@TenshiJS/builtin/ai/utils/CompanyRules";

/*
    3.1.25, the questions that have nothing to do with the work of a company, seen in code: they are stopped before any model, so
    they cost no tokens and no credits. Only the obvious ones: a question that names an outside topic (a sport, a horoscope, a
    lottery...) and has no word of work nor of the business. "Write an email to invite the team to the football match" has one, and
    a shop of sports clothes talks about football: those go to the small check before the model (AIRulesService), which reads them.

    Words, not meanings: the list is short on purpose and it has the five languages of Tenshi. A SaaS that wants more writes them in
    AI.RULES.DEFAULTS.FORBIDDEN_TOPICS (a topic, read by the check) or BLOCKED_WORDS (a word, in code).
*/

/** The words of each topic, whole words without accents. A word with another meaning at work ("match", "world") is not here. */
const OUTSIDE: Readonly<Record<string, readonly string[]>> = Object.freeze({
    sports: [
        "futbol", "futbolista", "futbolistas", "football", "footballer", "soccer", "futebol", "beisbol", "baseball", "baloncesto", "basketball", "basquete",
        "copa del mundo", "copa mundial", "world cup", "copa do mundo", "champions league", "superbowl", "super bowl", "fifa", "uefa", "concacaf",
        "nba", "nfl", "mlb", "formula 1", "olimpiadas", "olympics", "olympic games", "juegos olimpicos", "jogos olimpicos", "real madrid", "messi",
        "cristiano ronaldo", "deporte", "deportes", "deportivo", "deportivos", "deportiva", "deportivas", "sport", "sports", "esporte", "esportes",
        "サッカー", "野球", "ワールドカップ", "オリンピック", "バスケットボール", "足球", "世界杯", "奥运会", "篮球", "棒球",
    ],
    horoscope: [
        "horoscopo", "horoscopos", "horoscope", "horoscopes", "signo zodiacal", "signo del zodiaco", "zodiaco", "zodiac", "astrologia", "astrology",
        "tarot", "carta astral", "birth chart", "mapa astral", "星占い", "占い", "星座运势", "占星", "塔罗",
    ],
    gambling: [
        "loteria", "lottery", "loteria nacional", "casino", "cassino", "apuestas deportivas", "apuesta deportiva", "sports betting", "apostas esportivas",
        "ruleta", "roulette", "blackjack", "tragamonedas", "slot machine", "宝くじ", "カジノ", "彩票", "赌场",
    ],
    entertainment: [
        "videojuego", "videojuegos", "video game", "video games", "videogame", "videogames", "fortnite", "minecraft", "letra de la cancion", "song lyrics",
        "letra da musica", "farandula", "celebrity gossip", "telenovela", "telenovelas", "ビデオゲーム", "芸能人", "电子游戏", "明星八卦",
    ],
    politics: [
        "elecciones presidenciales", "presidential election", "presidential elections", "eleicoes presidenciais", "partido politico", "partidos politicos",
        "political party", "political parties", "por quien votar", "por quien voto", "who should i vote for", "who to vote for", "em quem votar",
        "大統領選挙", "总统选举",
    ],
});

/** The beginnings of the words of work: what they begin is a task, so the question goes on (to the small check). */
const WORK = [
    // es, pt
    "corre", "email", "mail", "mensaj", "mensag", "reunion", "reunia", "client", "factur", "fatur", "pedid", "venta", "vend", "reporte", "informe", "relatori",
    "tabl", "grafic", "tarea", "taref", "proyect", "projet", "presupuest", "orcament", "empres", "negoci", "emplead", "empregad", "funcionari", "colaborador",
    "usuari", "invit", "convid", "redact", "redig", "escrib", "escrev", "traduc", "traduz", "resum", "corrig", "correg", "public", "campan", "marketing",
    "promocion", "promoc", "anunci", "product", "produt", "servici", "servic", "preci", "prec", "contrat", "proveedor", "fornecedor", "inventari", "estoque",
    "credit", "pago", "pagar", "pagament", "cobr", "rol", "permis", "archiv", "arquiv", "document", "event", "actividad", "atividad", "nuestr", "noss", "plan",
    // en
    "messag", "meeting", "customer", "invoic", "order", "sale", "sell", "report", "tabl", "chart", "graph", "task", "project", "budget", "compan", "business",
    "employe", "staff", "user", "writ", "draft", "translat", "summar", "correct", "publish", "campaign", "promot", "advert", "servic", "pric", "supplier",
    "vendor", "stock", "pay", "charg", "role", "permission", "file", "activit", "our",
];
const WORK_NO_SPACES = [
    "メール", "会議", "顧客", "お客", "請求", "注文", "売上", "販売", "レポート", "報告", "表", "グラフ", "タスク", "予算", "会社", "社員", "招待", "翻訳", "要約", "商品", "製品",
    "価格", "契約", "在庫", "支払", "資料", "文書", "イベント", "邮件", "会议", "客户", "发票", "订单", "销售", "报告", "报表", "图表", "任务", "项目", "预算", "公司", "员工", "邀请",
    "翻译", "总结", "产品", "价格", "合同", "库存", "付款", "文件", "活动",
];

/** Scripts written without spaces: their words are found anywhere in the text. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Whether a folded text has one of [words] (whole, or only their beginning when [begins]). */
function matcher(words: readonly string[], begins: boolean): (folded: string) => boolean {
    const spaced = words.filter(word => !NO_SPACES.test(word)).map(word => word.replace(/\s+/g, "\\s+"));
    const anywhere = words.filter(word => NO_SPACES.test(word)).map(foldText);
    const pattern = spaced.length === 0 ? null : new RegExp(`(?<![\\p{L}\\p{N}])(?:${spaced.join("|")})${begins ? "" : "(?![\\p{L}\\p{N}])"}`, "u");
    return folded => (pattern !== null && pattern.test(folded)) || anywhere.some(word => folded.includes(word));
}

const TOPICS = Object.entries(OUTSIDE).map(([name, words]) => ({ name, has: matcher(words, false) }));
const hasWork = matcher([...WORK, ...WORK_NO_SPACES], true);

/**
 * The outside topic [question] obviously is about, or null (it may be work: the small check reads it). [about]: what the company says
 * of itself (its name and its business); a topic it talks about is never outside.
 */
export function outsideTopic(question: string, about: string): string | null {
    const asked = foldText(question);
    const topic = TOPICS.find(item => item.has(asked));
    if (topic === undefined || hasWork(asked)) return null;
    return TOPICS.some(item => item.name === topic.name && item.has(foldText(about))) ? null : topic.name;
}
