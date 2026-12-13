import { defaultUploaderOf, documentKeyOf, documentSpaceOf, isOrganizationSpace, spaceKeyOf, SYSTEM_SPACE } from '@TenshiJS/ai/rag/RagSpace';
import { scopeKeyOf } from '@TenshiJS/ai/rag/RagTypes';
import { documentToResponse, hitToResponse, readShareInput, versionToResponse } from '@TenshiJS/builtin/rag/dtos/RagDTO';
import { RAG_RULES } from '@TenshiJS/builtin/rag/utils/RagErrorRules';
import { ConstStatusJson } from '@TenshiJS/consts/Const';

/*
    3.1.8: the space of the sources of the RAG (the owner of the wallet), the key of a document, the space of a
    document after a move between modes, and what the answers show of a source an agency shares.
*/
describe('3.1.8: the sources of each space', () => {
    it('the space is the owner of the wallet: a person, an organization ("org:<id>") or the system', () => {
        expect(spaceKeyOf({ type: 'user', id: 'u1' })).toBe('u1');
        expect(spaceKeyOf({ type: 'organization', id: 'o1' })).toBe('org:o1');
        expect(spaceKeyOf(null)).toBe(SYSTEM_SPACE);
        expect([isOrganizationSpace('org:o1'), isOrganizationSpace('u1')]).toEqual([true, false]);
        expect(scopeKeyOf({ space: 'org:o1', collection: 'manuals' })).toBe('org:o1/manuals');
        // Who added a version when the caller does not say: the person of a personal space, else nobody
        expect([defaultUploaderOf('u1'), defaultUploaderOf('org:o1'), defaultUploaderOf(SYSTEM_SPACE)]).toEqual(['u1', null, null]);
    });

    it('after a move, a document goes to its organization (multi) or to who added it (single); the key depends on the space', () => {
        expect(documentSpaceOf({ tenant_id: 'o1', user_id: 'u1' }, true)).toBe('org:o1');
        expect(documentSpaceOf({ tenant_id: 'o1', user_id: 'u1' }, false)).toBe('u1');
        expect(documentSpaceOf({ tenant_id: null, user_id: 'u1' }, true)).toBe('u1');
        expect(documentSpaceOf({ tenant_id: null, user_id: null }, false)).toBe(SYSTEM_SPACE);
        const key = documentKeyOf('o1', 'org:o1', 'manuals', 'a.md');
        expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(documentKeyOf('o1', 'org:o1', 'manuals', 'a.md')).toBe(key);
        expect(documentKeyOf('o1', 'u1', 'manuals', 'a.md')).not.toBe(key);
    });

    it('a source of the agency is marked and never says who of the agency added it', () => {
        const document: any = { id: 1, collection: 'c', source: 's', title: null, status: 'indexed', revision: 2, user_id: 'u-agency',
                                shared_with_clients: true, char_count: 1, chunk_count: 1, error_message: null, extraction_id: null };
        expect(documentToResponse(document)).toEqual(expect.objectContaining({ uploaded_by: 'u-agency', shared_with_clients: true, from_agency: false }));
        expect(documentToResponse({ ...document, fromAgency: true })).toEqual(expect.objectContaining({ uploaded_by: null, from_agency: true }));
        const version: any = { revision: 2, title: null, char_count: 1, uploaded_by: 'u-agency', created_date: new Date(0) };
        expect([versionToResponse(version, false).uploaded_by, versionToResponse(version, true).uploaded_by]).toEqual(['u-agency', null]);
        const hit: any = { chunkId: 1, documentId: 1, source: 's', title: null, chunkIndex: 0, content: 'x', score: 1, matchedBy: ['keywords'] };
        expect([hitToResponse(hit, 0).from_agency, hitToResponse({ ...hit, fromAgency: true }, 0).from_agency]).toEqual([false, true]);
    });

    it('sharing takes a true or false, and its refusals answer 403 and 409', () => {
        expect([readShareInput({ shared_with_clients: true }), readShareInput({ shared_with_clients: false })]).toEqual([true, false]);
        for (const body of [{}, { shared_with_clients: 'yes' }, null]) expect(() => readShareInput(body)).toThrow('shared_with_clients');
        const codes = (RAG_RULES[1] as any).codes;
        expect([codes.FORBIDDEN, codes.NOT_AGENCY]).toEqual([ConstStatusJson.FORBIDDEN, ConstStatusJson.CONFLICT]);
    });
});
