import { PassThrough } from 'stream';
import { Choice, createPrompter } from '../../automation/Prompter';

/*
    The questions of the installer (automation/Prompter.ts) with simulated input: the defaults, the wrong answers that
    are asked again, the end of the input, and the hidden prompt, which never writes what is typed.
*/

const OPTIONS: Choice[] = [{ value: 'a', label: 'Alpha', hint: 'the first' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Gamma' }];
const HIDDEN = 'a-made-up-hidden-value';

function session(lines: string[] | null, options: { tty?: boolean } = {}) {
    const input = new PassThrough();
    if (options.tty) (input as any).isTTY = true;
    const output = new PassThrough();
    let written = '';
    output.on('data', chunk => { written += chunk.toString(); });
    const prompter = createPrompter(input, output);
    if (lines !== null) {
        input.write(lines.length > 0 ? `${lines.join('\n')}\n` : '');
        input.end();
    }
    return { prompter, input, text: () => written };
}

describe('text, confirm, select and multiselect', () => {
    it('text gives the answer, or the default on Enter and at the end of the input', async () => {
        const { prompter, text } = session(['Mine', '']);
        expect(await prompter.text('Name', 'default')).toBe('Mine');
        expect(await prompter.text('Other', 'default')).toBe('default');
        expect(await prompter.text('No default')).toBe('');
        expect(await prompter.text('After the end', 'kept')).toBe('kept');
        expect(text()).toContain('? Name (default): ');
        prompter.close();
    });

    it('confirm understands yes and no, asks again for anything else and keeps the default on Enter', async () => {
        const { prompter, text } = session(['y', 'NO', 'maybe', 'si', '', '']);
        expect(await prompter.confirm('One?', false)).toBe(true);
        expect(await prompter.confirm('Two?', true)).toBe(false);
        expect(await prompter.confirm('Three?', false)).toBe(true);
        expect(text()).toContain('Answer y or n.');
        expect(await prompter.confirm('Four?', true)).toBe(true);
        expect(await prompter.confirm('Five?', false)).toBe(false);
        expect(await prompter.confirm('Six?', true)).toBe(true);
        expect(text()).toContain('[Y/n]');
        expect(text()).toContain('[y/N]');
        prompter.close();
    });

    it('select takes a number or a name, asks again for what is not an option and keeps the default', async () => {
        const { prompter, text } = session(['2', 'C', '9', 'nope', 'a', '']);
        expect(await prompter.select('Pick', OPTIONS, 'a')).toBe('b');
        expect(await prompter.select('Pick', OPTIONS, 'a')).toBe('c');
        expect(await prompter.select('Pick', OPTIONS, 'a')).toBe('a');
        expect(text()).toContain('"9" is not one of the options');
        expect(text()).toContain('"nope" is not one of the options');
        expect(text()).toContain('1) Alpha - the first');
        expect(text()).toContain('2) Beta');
        expect(await prompter.select('Pick', OPTIONS, 'c')).toBe('c');
        expect(await prompter.select('Pick', OPTIONS, 'b')).toBe('b');
        prompter.close();
    });

    it('multiselect takes numbers and names, "none", repeated values once, and asks again when one is not in the list', async () => {
        const { prompter, text } = session(['1, c', 'none', 'a,a,2', '1, 7, zz', 'b', '']);
        expect(await prompter.multiselect('Pick', OPTIONS, ['b'])).toEqual(['a', 'c']);
        expect(await prompter.multiselect('Pick', OPTIONS, ['b'])).toEqual([]);
        expect(await prompter.multiselect('Pick', OPTIONS, ['b'])).toEqual(['a', 'b']);
        expect(await prompter.multiselect('Pick', OPTIONS, [])).toEqual(['b']);
        expect(text()).toContain('"7", "zz" are not in the list');
        expect(await prompter.multiselect('Pick', OPTIONS, ['a', 'c'])).toEqual(['a', 'c']);
        expect(await prompter.multiselect('Pick', OPTIONS, [])).toEqual([]);
        expect(text()).toContain('[none]');
        prompter.close();
        const single = session(['9', '1']);
        expect(await single.prompter.multiselect('Pick', OPTIONS, [])).toEqual(['a']);
        expect(single.text()).toContain('"9" is not in the list');
        single.prompter.close();
    });

    it('a question waits for the line when the input is slow, and answers with the default when the input ends first', async () => {
        const { prompter, input } = session(null);
        const answer = prompter.text('Slow', 'default');
        input.write('late\n');
        expect(await answer).toBe('late');
        const ended = prompter.text('Ends', 'fallback');
        input.end();
        expect(await ended).toBe('fallback');
        prompter.close();
    });
});

describe('the hidden prompt', () => {
    it('reads the value without writing it, and the questions around it are shown as usual', async () => {
        const { prompter, text } = session(['before', HIDDEN, 'after']);
        expect(await prompter.text('First')).toBe('before');
        expect(await prompter.secret('Password')).toBe(HIDDEN);
        expect(await prompter.text('Last')).toBe('after');
        expect(text()).toContain('? Password (hidden): ');
        expect(text()).not.toContain(HIDDEN);
        expect(text()).toContain('before');
        expect(text()).toContain('after');
        prompter.close();
    });

    it('gives an empty text on Enter and at the end of the input', async () => {
        const { prompter } = session(['']);
        expect(await prompter.secret('Password')).toBe('');
        expect(await prompter.secret('Again')).toBe('');
        prompter.close();
    });

    it('in a terminal, what the person types is not echoed, and the other questions are echoed by the terminal itself', async () => {
        const { prompter, input, text } = session(null, { tty: true });
        const secret = prompter.secret('Password');
        input.write(`${HIDDEN}\n`);
        expect(await secret).toBe(HIDDEN);
        expect(text()).not.toContain(HIDDEN);
        const visible = prompter.text('Visible');
        input.write('shown\n');
        expect(await visible).toBe('shown');
        expect(text()).toContain('shown');
        prompter.say('a line');
        expect(text()).toContain('a line\n');
        prompter.close();
    });
});
