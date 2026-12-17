import { blanksOf, fillBlanks, valueOfBlank } from '@TenshiJS/ai/tasks/TaskText';
import { registerAITask, registeredAITasks, unregisterAITask } from '@TenshiJS/ai/tasks/AITasks';

/* 3.1.24: the blanks of a task ("[customer]") and the registry of the tasks of a SaaS. */

describe('3.1.24: the blanks of a task', () => {
    it('finds each one once, in its order, whatever its capitals and spaces', () => {
        expect(blanksOf('To [Customer] about [the  topic]. Thank [customer].')).toEqual(['Customer', 'the topic']);
        expect(blanksOf('[correo del cliente] [顧客]')).toEqual(['correo del cliente', '顧客']);
    });

    it('leaves out the citations, the marks of a list and the links', () => {
        expect(blanksOf('See [1] and [us](https://example.com)\n- [ ] one\n- [x] two\n[]')).toEqual([]);
        expect(blanksOf(`[${'a'.repeat(61)}] [a\nb]`)).toEqual([]);
    });

    it('puts each value as it was written, once', () => {
        expect(fillBlanks('[a] and [B], [c] [1]', { A: '[b]', b: '$& $1' })).toBe('[b] and $& $1, [c] [1]');
        expect(valueOfBlank({ 'The Topic': 'x' }, 'the topic')).toBe('x');
        expect(valueOfBlank({}, 'the topic')).toBeUndefined();
    });
});

describe('3.1.24: the tasks a SaaS registers', () => {
    const task = { name: 'one-task', title: 'One', description: 'Does it.', text: 'Do [it]' };

    afterEach(() => unregisterAITask('one-task'));

    it('keeps the order and replaces the one with the same name', () => {
        registerAITask(task);
        registerAITask({ ...task, title: 'Again' });
        expect(registeredAITasks().filter(item => item.name === 'one-task').map(item => item.title)).toEqual(['Again']);
    });

    it('refuses the ones that could not work', () => {
        expect(() => registerAITask({ ...task, name: '12' })).toThrow('needs a name');
        expect(() => registerAITask({ ...task, text: ' ' })).toThrow('needs a title, a description and a text');
        expect(() => registerAITask({ ...task, fields: [{ name: 'other', kind: 'text' }] })).toThrow('has no [other]');
        expect(() => registerAITask({ ...task, fields: [{ name: 'it', kind: 'choice' }] })).toThrow('needs choices');
        expect(() => registerAITask({ ...task, text: '[a][b][c][d][e][f][g]' })).toThrow('the most is 6');
    });
});
