/*
    The device of a session in words ("Chrome · Windows"), read from the user agent. It is what the person
    recognizes in the list of their sessions and in the email of a new device; the whole user agent is kept
    beside it. Only names everybody writes the same way in every language: nothing to translate.
*/

/** In this order: many browsers also name the engine they come from (Edge says Chrome, Chrome says Safari). */
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
    [/\bEdg(?:e|A|iOS)?\//, "Edge"],
    [/\bOPR\/|\bOpera\b/, "Opera"],
    [/\bSamsungBrowser\//, "Samsung Internet"],
    [/\bFirefox\/|\bFxiOS\//, "Firefox"],
    [/\bChrome\/|\bCriOS\/|\bChromium\//, "Chrome"],
    [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

/** The phones first: Android says Linux, and the iPhone says Mac OS X. */
const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
    [/\biPhone\b/, "iPhone"],
    [/\biPad\b/, "iPad"],
    [/\bAndroid\b/, "Android"],
    [/\bWindows\b/, "Windows"],
    [/\bCrOS\b/, "ChromeOS"],
    [/\bMac(?:intosh| OS X)\b/, "Mac"],
    [/\bLinux\b/, "Linux"],
];

const nameIn = (list: ReadonlyArray<[RegExp, string]>, userAgent: string): string | null =>
    list.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;

/**
 * What makes two logins the same device for the alert of a new device: the browser family and the system, never their
 * versions (a browser that updates itself is not a new device). A client none of them names is compared whole.
 */
export function deviceKeyOf(userAgent: string): string {
    const browser = nameIn(BROWSERS, userAgent);
    const system = nameIn(SYSTEMS, userAgent);
    return browser === null && system === null ? `agent:${userAgent}` : `${browser ?? "?"}|${system ?? "?"}`;
}

/** "Chrome · Windows", only the part that is known, or null (a script, an unknown client). */
export function deviceWords(userAgent: string | null | undefined): string | null {
    if (!userAgent) return null;
    const words = [nameIn(BROWSERS, userAgent), nameIn(SYSTEMS, userAgent)].filter(part => part !== null);
    return words.length === 0 ? null : words.join(" · ");
}
