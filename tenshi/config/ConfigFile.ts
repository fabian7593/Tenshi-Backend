import fs from "fs";

/*
    How the commands write a configuration file: a copy of the old one is kept next to it and the new text has the indentation of the
    old one, so the change that git shows is the change that was made. Used by init, apikey and config set.
*/

const two = (value: number) => String(value).padStart(2, "0");

/** [date] as 20261210153045, in the time of this computer (it is part of a file name). */
export function fileStamp(date: Date): string {
    return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** Copies [file] to <file>.bak-<time> and returns the path of the copy. A copy that is already there is never replaced. */
export function backupFile(file: string, now: Date): string {
    const base = `${file}.bak-${fileStamp(now)}`;
    let copy = base;
    for (let number = 2; fs.existsSync(copy); number++) copy = `${base}-${number}`;
    fs.copyFileSync(file, copy);
    return copy;
}

/** The text of [config] with the indentation and the final line break of [original] (4 spaces when it has no lines). */
export function configText(config: unknown, original: string): string {
    const indent = /\n( +)"/.exec(original)?.[1].length ?? 4;
    return `${JSON.stringify(config, null, indent)}${original.endsWith("\n") ? "\n" : ""}`;
}
