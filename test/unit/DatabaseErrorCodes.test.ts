import { databaseAnswerOf, sentFieldsOf } from '@TenshiJS/errors/DatabaseErrorCodes';

/*
    A database error becomes OUR stable code: never the engine's errno, sqlstate, index or column name. A field is
    named only when the client sent it.
*/

describe('databaseAnswerOf', () => {
    const dup = (text: string) => ({ code: 'ER_DUP_ENTRY', sqlMessage: text });

    it('a unique violation names the field the client sent, else it is a plain conflict', () => {
        expect(databaseAnswerOf(dup("Duplicate entry 'a@b.c' for key 'users.IDX_users_email'"), ['email', 'name'])).toEqual(
            { status: 'CONFLICT', data: { errors: [{ field: 'email', code: 'duplicate' }] } });
        // the longest name the client sent that the key contains wins
        expect(databaseAnswerOf(dup("Duplicate entry 'x' for key 'orgs.UQ_orgs_slug_name'"), ['name', 'slug_name', 'id'])).toEqual(
            { status: 'CONFLICT', data: { errors: [{ field: 'slug_name', code: 'duplicate' }] } });
        // whatever the order the fields came in
        expect(databaseAnswerOf(dup("Duplicate entry 'x' for key 'orgs.UQ_orgs_slug_name'"), ['slug_name', 'name'])).toEqual(
            { status: 'CONFLICT', data: { errors: [{ field: 'slug_name', code: 'duplicate' }] } });
        // a column the client did not send, or a name of 2 letters, is never returned
        expect(databaseAnswerOf(dup("Duplicate entry 'x' for key 'users.IDX_users_email'"), ['name'])).toEqual({ status: 'CONFLICT', data: { reason: 'conflict' } });
        expect(databaseAnswerOf(dup("Duplicate entry 'x' for key 'users.id'"), ['id'])).toEqual({ status: 'CONFLICT', data: { reason: 'conflict' } });
        expect(databaseAnswerOf(dup('no key in this text'), [])).toEqual({ status: 'CONFLICT', data: { reason: 'conflict' } });
    });

    it('a text too long or a null value is a validation of the field, or invalid_value when it cannot be told', () => {
        expect(databaseAnswerOf({ code: 'ER_DATA_TOO_LONG', sqlMessage: "Data too long for column 'title' at row 1" }, ['title'])).toEqual(
            { status: 'VALIDATIONS', data: { errors: [{ field: 'title', code: 'too_long' }] } });
        expect(databaseAnswerOf({ code: 'ER_DATA_TOO_LONG', sqlMessage: "Data too long for column 'title' at row 1" }, ['other'])).toEqual(
            { status: 'VALIDATIONS', data: { reason: 'invalid_value' } });
        expect(databaseAnswerOf({ code: 'ER_BAD_NULL_ERROR', sqlMessage: "Column 'title' cannot be null" }, ['title'])).toEqual(
            { status: 'VALIDATIONS', data: { errors: [{ field: 'title', code: 'required' }] } });
        expect(databaseAnswerOf({ code: 'ER_BAD_NULL_ERROR', sqlMessage: "Column 'title' cannot be null" }, [])).toEqual(
            { status: 'VALIDATIONS', data: { reason: 'invalid_value' } });
    });

    it('a missing reference is invalid_reference and a referenced row is a conflict', () => {
        for (const code of ['ER_NO_REFERENCED_ROW_2', 'ER_NO_REFERENCED_ROW']) {
            expect(databaseAnswerOf({ code }, [])).toEqual({ status: 'VALIDATIONS', data: { reason: 'invalid_reference' } });
        }
        for (const code of ['ER_ROW_IS_REFERENCED_2', 'ER_ROW_IS_REFERENCED']) {
            expect(databaseAnswerOf({ code }, [])).toEqual({ status: 'CONFLICT', data: { reason: 'conflict' } });
        }
    });

    it('the code can come in the message, and anything else stays the generic error', () => {
        expect(databaseAnswerOf(new Error("ER_NO_REFERENCED_ROW_2: Cannot add or update a child row"), [])).toEqual(
            { status: 'VALIDATIONS', data: { reason: 'invalid_reference' } });
        expect(databaseAnswerOf({ code: 'ER_LOCK_DEADLOCK' }, [])).toBeNull();
        expect(databaseAnswerOf(new Error('boom'), [])).toBeNull();
        expect(databaseAnswerOf(null, [])).toBeNull();
        expect(databaseAnswerOf('ER_DUP_ENTRY', [])).toEqual({ status: 'CONFLICT', data: { reason: 'conflict' } });
    });

    it('the fields a request carried are only names, from the body and the query', () => {
        expect(sentFieldsOf({ body: { name: 'x', age: 3 }, query: { page: '1' } })).toEqual(['name', 'age', 'page']);
        expect(sentFieldsOf({ body: ['a', 'b'], query: null })).toEqual([]);
        expect(sentFieldsOf(undefined)).toEqual([]);
    });
});
