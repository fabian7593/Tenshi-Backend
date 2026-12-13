import {
    conversationSpaceOf, defaultUploaderOf, documentKeyOf, documentSpaceOf, isConversationSpace, isOrganizationSpace, spaceKeyOf, SYSTEM_SPACE,
} from '@TenshiJS/ai/rag/RagSpace';
import { citationOf, RagError } from '@TenshiJS/ai/rag/RagService';
import { RagLimitError } from '@TenshiJS/ai/rag/RagLimits';
import { liveCounterOf, registerLiveUsage } from '@TenshiJS/billing/LiveUsage';
import { AI_RULES } from '@TenshiJS/builtin/ai/utils/AIErrorRules';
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
        const codes = (RAG_RULES.find(rule => rule.errorClass === RagError) as any).codes;
        expect([codes.FORBIDDEN, codes.NOT_AGENCY]).toEqual([ConstStatusJson.FORBIDDEN, ConstStatusJson.CONFLICT]);
    });
});

describe('3.1.9: attachments, citations and the limits of the sources', () => {
    it('an attachment lives in the space of its conversation, which nobody uploads to by default', () => {
        expect(conversationSpaceOf('c-1')).toBe('conv:c-1');
        expect([isConversationSpace('conv:c-1'), isConversationSpace('org:o1'), isConversationSpace('u1')]).toEqual([true, false, false]);
        expect(defaultUploaderOf('conv:c-1')).toBeNull();
    });

    it('a citation says whether it is an attachment or a source of the agency', () => {
        const hit = { chunkId: 1, documentId: 7, source: 'contract.pdf', title: null, chunkIndex: 0, content: 'x'.repeat(500), score: 1,
                      matchedBy: ['keywords' as const], attachment: true };
        expect(citationOf(2, hit)).toEqual({ n: 2, documentId: 7, source: 'contract.pdf', title: null, chunkIndex: 0, excerpt: 'x'.repeat(200),
                                             fromAgency: false, attachment: true });
    });

    it('a source past a limit answers 402 rag_limit with the numbers, in the RAG and in the AI routes', () => {
        const error = new RagLimitError('no room', { metric: 'rag.documents', limit: 3, used: 3, plan: 'free', upgrade_available: true });
        expect(error).toBeInstanceOf(RagError);
        expect(error.code).toBe('LIMIT_REACHED');
        const sent: unknown[] = [];
        const httpExec = { dynamicErrorMessageDirectly: (...args: unknown[]) => sent.push(args) };
        for (const rules of [RAG_RULES, AI_RULES]) {
            (rules.find(rule => rule.errorClass === RagError) as any).codes.LIMIT_REACHED(error, httpExec);
        }
        expect(sent).toEqual([0, 1].map(() => [ConstStatusJson.PAYMENT_REQUIRED, 'no room',
            { reason: 'rag_limit', metric: 'rag.documents', limit: 3, used: 3, plan: 'free', upgrade_available: true }]));
    });

    it('a stock a person has too counts in single mode; a stock of organizations only does not', () => {
        const counter = async () => 4;
        registerLiveUsage('test.person_stock', counter, { everyMode: true });
        registerLiveUsage('test.org_stock', counter);
        expect([liveCounterOf('test.person_stock'), liveCounterOf('test.person_stock', true)]).toEqual([counter, counter]);
        expect([liveCounterOf('test.org_stock'), liveCounterOf('test.org_stock', true)]).toEqual([counter, undefined]);
        expect(liveCounterOf('test.nothing')).toBeUndefined();
    });
});
