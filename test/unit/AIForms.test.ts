import {
    aiForm, aiFormProblems, aiFormSchema, AIFormDefinition, describeAIFormFields, filledAIFormFields, knownAIFormValues, registerAIForm,
    unregisterAIFormForTests,
} from '@TenshiJS/ai/forms/AIForms';
import { validateJsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { readFormCompleteInput } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';
import { notificationTemplateForm } from '@TenshiJS/builtin/notification/utils/NotificationTemplateForm';

/*
    3.1.12, "Complete with AI": the forms registered in the server, the schema the answer must follow (one value per
    language for a translatable field, null when the AI has nothing, no other field), the values already written that
    go to the model, and the body of the route.
*/

const form: AIFormDefinition = {
    key: 'crm.contact', module: 'crm', permission: 'crm.create', description: 'A contact of the CRM',
    fields: [
        { name: 'name', type: 'text', maxLength: 60, description: 'The full name' },
        { name: 'notes', type: 'long_text', description: 'What to remember' },
        { name: 'priority', type: 'choice', options: ['low', 'high'], description: 'How soon to call' },
        { name: 'seats', type: 'integer', minimum: 1, maximum: 500, description: 'How many seats' },
        { name: 'call_on', type: 'date', description: 'When to call' },
        { name: 'vip', type: 'boolean', description: 'Whether it is a VIP' },
        { name: 'tags', type: 'list', maxItems: 3, description: 'Short tags' },
        { name: 'greeting', type: 'text', maxLength: 80, translatable: true, description: 'How to greet them' },
    ],
};

describe('3.1.12 the forms the AI may fill', () => {
    afterEach(() => unregisterAIFormForTests('crm.contact'));

    it('registers a valid form and refuses one that is not', () => {
        expect(aiFormProblems(form)).toEqual([]);
        registerAIForm(form);
        expect(aiForm('crm.contact')).toBe(form);
        expect(aiForm('crm.unknown')).toBeNull();
        const bad: AIFormDefinition = {
            key: 'Contact', module: '', permission: '', description: ' ',
            fields: [{ name: 'Name', type: 'color' as any, description: '' }, { name: 'kind', type: 'choice', description: 'x' }, { name: 'kind', type: 'text', description: 'y' }],
        };
        expect(aiFormProblems(bad)).toEqual([
            'the key "Contact" must be "<module>.<name>" in lowercase', 'it needs its module', 'it needs the permission of the route that saves it',
            'it needs a description', 'the field "Name" must be lowercase letters, digits and _', 'the field "Name" has an unknown type "color"',
            'the field "Name" needs a description', 'the field "kind" is a choice without options', 'the field "kind" is repeated',
        ]);
        expect(() => registerAIForm(bad)).toThrow('The AI form "Contact" is not valid');
    });

    it('builds the schema: every field required, null when unknown, no other field, one value per language', () => {
        const schema = aiFormSchema(form, ['en', 'es']);
        expect(schema.required).toEqual(form.fields.map(field => field.name));
        expect(schema.additionalProperties).toBe(false);
        expect(schema.properties!.name).toEqual({ type: ['string', 'null'], maxLength: 60, description: 'The full name' });
        expect(schema.properties!.notes.maxLength).toBe(2000);
        expect(schema.properties!.priority.enum).toEqual(['low', 'high', null]);
        expect(schema.properties!.greeting).toEqual(expect.objectContaining({
            type: 'object', required: ['en', 'es'], additionalProperties: false,
            properties: { en: { type: ['string', 'null'], maxLength: 80 }, es: { type: ['string', 'null'], maxLength: 80 } },
        }));
        const answer = {
            name: 'Ana Ejemplo', notes: null, priority: 'high', seats: 12, call_on: '2026-12-20', vip: false, tags: ['bakery'],
            greeting: { en: 'Hi Ana', es: 'Hola Ana' },
        };
        expect(validateJsonSchema(answer, schema)).toEqual([]);
        expect(validateJsonSchema({ ...answer, priority: 'urgent' }, schema)).not.toEqual([]);
        expect(validateJsonSchema({ ...answer, seats: 900 }, schema)).not.toEqual([]);
        expect(validateJsonSchema({ ...answer, call_on: '20/12/2026' }, schema)).not.toEqual([]);
        expect(validateJsonSchema({ ...answer, tags: ['a', 'b', 'c', 'd'] }, schema)).not.toEqual([]);
        expect(validateJsonSchema({ ...answer, greeting: { en: 'Hi' } }, schema)).not.toEqual([]);
        expect(validateJsonSchema({ ...answer, password: 'x' }, schema)).not.toEqual([]);
    });

    it('describes the fields for the model, one line each', () => {
        expect(describeAIFormFields(form).split('\n')).toEqual([
            '- name (text, at most 60 characters): The full name',
            '- notes (long_text, at most 2000 characters): What to remember',
            '- priority (choice, one of: low, high): How soon to call',
            '- seats (integer, minimum 1, maximum 500): How many seats',
            '- call_on (date, YYYY-MM-DD): When to call',
            '- vip (boolean): Whether it is a VIP',
            '- tags (list): Short tags',
            '- greeting (text, at most 80 characters, one value per language): How to greet them',
        ]);
    });

    it('sends the model only the values the form has, and says which fields a proposal filled', () => {
        expect(knownAIFormValues(form, { name: 'Ana', password: 'x', notes: '', vip: false, tags: ['a'], seats: { evil: 1 },
            greeting: { es: 'Hola', fr: 'Salut', en: '' } }, ['en', 'es'])).toEqual({ name: 'Ana', vip: false, tags: ['a'], greeting: { es: 'Hola' } });
        expect(knownAIFormValues(form, null)).toEqual({});
        expect(filledAIFormFields(form, {
            name: 'Ana', notes: null, priority: null, seats: 0, call_on: '', vip: false, tags: [], greeting: { en: null, es: 'Hola' },
        })).toEqual(['name', 'seats', 'vip', 'greeting']);
    });

    it('reads the body of POST /ai/forms/:id/complete', () => {
        expect(readFormCompleteInput({ description: '  A bakery in Heredia  ' })).toEqual({ description: 'A bakery in Heredia', values: null, tier: 'standard' });
        expect(readFormCompleteInput({ description: 'x', values: { name: 'Ana' }, tier: 'advanced' })).toEqual({ description: 'x', values: { name: 'Ana' }, tier: 'advanced' });
        const fieldOf = (body: any) => { try { readFormCompleteInput(body); return null; } catch (error: any) { return error.fieldErrors?.[0]; } };
        expect(fieldOf({})).toEqual(expect.objectContaining({ field: 'description', code: 'required' }));
        expect(fieldOf({ description: 'x'.repeat(4001) })).toEqual(expect.objectContaining({ field: 'description', code: 'too_long' }));
        expect(fieldOf({ description: 'x', values: ['a'] })).toEqual(expect.objectContaining({ field: 'values', code: 'invalid' }));
        expect(fieldOf({ description: 'x', tier: 'premium' })).toEqual(expect.objectContaining({ field: 'tier', code: 'invalid' }));
    });

    it('the notification form of Tenshi: its texts in every language and the kinds of the configuration', () => {
        const notification = notificationTemplateForm(['GENERAL', 'BILLING']);
        expect(aiFormProblems(notification)).toEqual([]);
        expect(notification.permission).toBe('notification.create');
        expect(notification.fields.filter(field => field.translatable).map(field => field.name)).toEqual(['subject', 'notification_message', 'email_message', 'action_text']);
        expect(notification.fields.find(field => field.name === 'type')!.options).toEqual(['GENERAL', 'BILLING']);
        expect(notificationTemplateForm([]).fields.find(field => field.name === 'type')!.options).toEqual(['GENERAL']);
    });
});
