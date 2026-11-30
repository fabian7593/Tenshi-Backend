import readline from 'readline';
import { Readable, Writable } from 'stream';

/*
    The questions of npm run tenshi init: plain readline (no dependency), with a hidden prompt for the passwords.

    The lines of the input are queued, so the answers can be written all at once (a test, a pipe) and each question
    still gets its own. When the input ends, every question gets its default.
*/

/** One option of a select or a multiselect. */
export interface Choice {
    value: string;
    label: string;
    /** What it means, shown after the label */
    hint?: string;
}

export interface Prompter {
    /** A free text; Enter keeps [fallback]. */
    text(question: string, fallback?: string): Promise<string>;
    /** A text that is not shown while it is typed (and never written to the output). Enter gives "". */
    secret(question: string): Promise<string>;
    confirm(question: string, fallback: boolean): Promise<boolean>;
    /** One of [options]: its number or its value; Enter keeps [fallback]. */
    select(question: string, options: Choice[], fallback: string): Promise<string>;
    /** Several of [options]: numbers or values split by commas ("none" = nothing); Enter keeps [fallback]. */
    multiselect(question: string, options: Choice[], fallback: string[]): Promise<string[]>;
    say(text: string): void;
    close(): void;
}

/** A Writable that passes everything to [output] unless it is muted (what the terminal echoes of a password). */
class MutableOutput extends Writable {
    muted = false;

    constructor(private readonly target: Writable) {
        super();
    }

    _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
        if (!this.muted) this.target.write(chunk, encoding);
        callback();
    }
}

export function createPrompter(input: Readable, output: Writable): Prompter {
    const out = new MutableOutput(output);
    const rl = readline.createInterface({ input, output: out, terminal: (input as { isTTY?: boolean }).isTTY === true });
    const queued: string[] = [];
    const waiting: Array<(line: string | null) => void> = [];
    let closed = false;
    rl.on('line', line => {
        const next = waiting.shift();
        if (next) next(line); else queued.push(line);
    });
    rl.on('close', () => {
        closed = true;
        waiting.splice(0).forEach(next => next(null));
    });

    /** The next line the person wrote (null when the input ended). */
    const nextLine = (): Promise<string | null> => {
        if (queued.length > 0) return Promise.resolve(queued.shift() as string);
        if (closed) return Promise.resolve(null);
        return new Promise(resolve => waiting.push(resolve));
    };

    const ask = async (question: string, hidden = false): Promise<string | null> => {
        // Node 24+ throws ERR_USE_AFTER_CLOSE when a closed readline prompts: once the input ended, write the question
        if (closed) {
            output.write(question);
        } else {
            rl.setPrompt(question);
            rl.prompt();
        }
        out.muted = hidden;
        const line = await nextLine();
        out.muted = false;
        if (hidden) output.write('\n');
        else if (line === null) output.write('\n');
        else if (!(input as { isTTY?: boolean }).isTTY) output.write(`${line}\n`);
        return line === null ? null : line.trim();
    };

    const say = (text: string) => { output.write(`${text}\n`); };

    const listOf = (options: Choice[]): void => {
        options.forEach((option, index) => say(`  ${index + 1}) ${option.label}${option.hint ? ` - ${option.hint}` : ''}`));
    };

    /** The value of [token] (its number or its value), or null. */
    const pick = (options: Choice[], token: string): string | null => {
        const byNumber = /^\d+$/.test(token) ? options[Number(token) - 1] : undefined;
        const found = byNumber ?? options.find(option => option.value.toLowerCase() === token.toLowerCase());
        return found ? found.value : null;
    };

    return {
        say,
        close: () => { if (!closed) rl.close(); },

        async text(question, fallback = '') {
            const answer = await ask(`? ${question}${fallback !== '' ? ` (${fallback})` : ''}: `);
            return answer === null || answer === '' ? fallback : answer;
        },

        async secret(question) {
            return (await ask(`? ${question} (hidden): `, true)) ?? '';
        },

        async confirm(question, fallback) {
            for (;;) {
                const answer = await ask(`? ${question} [${fallback ? 'Y/n' : 'y/N'}]: `);
                if (answer === null || answer === '') return fallback;
                if (/^(y|yes|s|si)$/i.test(answer)) return true;
                if (/^(n|no)$/i.test(answer)) return false;
                say('  Answer y or n.');
            }
        },

        async select(question, options, fallback) {
            say(`? ${question}`);
            listOf(options);
            for (;;) {
                const answer = await ask(`  Choose [${fallback}]: `);
                if (answer === null || answer === '') return fallback;
                const value = pick(options, answer);
                if (value !== null) return value;
                say(`  "${answer}" is not one of the options: write its number or its name.`);
            }
        },

        async multiselect(question, options, fallback) {
            say(`? ${question}`);
            listOf(options);
            for (;;) {
                const answer = await ask(`  Choose several, split by commas, or "none" [${fallback.join(', ') || 'none'}]: `);
                if (answer === null || answer === '') return fallback;
                if (answer.toLowerCase() === 'none') return [];
                const tokens = answer.split(',').map(token => token.trim()).filter(Boolean);
                const values = tokens.map(token => pick(options, token));
                const bad = tokens.filter((_, index) => values[index] === null);
                if (bad.length === 0) return [...new Set(values as string[])];
                say(`  ${bad.map(token => `"${token}"`).join(', ')} ${bad.length > 1 ? 'are' : 'is'} not in the list: write numbers or names.`);
            }
        },
    };
}
