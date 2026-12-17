import ConfigManager from '@TenshiJS/config/ConfigManager';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagError } from '@TenshiJS/ai/rag/RagService';
import { EmbeddingsError } from '@TenshiJS/embeddings/EmbeddingTypes';
import {
    answerToResponse, collectionOf, documentToResponse, hitToResponse, MAX_K, RagRequestError, readDocumentInput, readQueryInput,
} from '@TenshiJS/builtin/rag/dtos/RagDTO';
import RagController from '@TenshiJS/builtin/rag/controllers/RagController';
import { ragModule } from '@TenshiJS/builtin/rag/RagModule';
import { fakeResponse } from '../support/http';

/*
    The module rag without a database: what its bodies may carry, the shape of its answers, the status
    of each error, and its declaration (the routes and the queue are test/e2e/Rag.e2e.test.ts).
*/

const ai = ConfigManager.getInstance().getConfig().AI;

describe('RAG module: reading the bodies', () => {
    it('a document is a source and a text, or a text extraction, in a collection', () => {
        expect(readDocumentInput({ source: ' manual.md ', text: ' Body ' }, ai)).toEqual({ collection: 'default', title: null, extractionId: null, source: 'manual.md', text: 'Body' });
        expect(readDocumentInput({ extraction_id: '7', collection: 'faq', title: 'Invoice' }, ai))
            .toEqual({ collection: 'faq', title: 'Invoice', extractionId: 7, source: null, text: null });
        expect(() => readDocumentInput({ extraction_id: 7, text: 'x' }, ai)).toThrow('send "text" or "extraction_id", not both');
        expect(() => readDocumentInput({ text: 'Body' }, ai)).toThrow('"source" is required');
        expect(() => readDocumentInput({ source: 's', text: 'x'.repeat(ai.LIMITS.MAX_DOCUMENT_CHARS + 1) }, ai)).toThrow(`longer than ${ai.LIMITS.MAX_DOCUMENT_CHARS}`);
        expect(() => readDocumentInput({ source: 's', text: 't', collection: '../etc' }, ai)).toThrow('"collection" may only have');
        expect(() => readDocumentInput({ source: 's', text: 't', title: 5 }, ai)).toThrow('"title" must be a text');
        expect(() => readDocumentInput({ source: 's', text: 't', title: 'x'.repeat(251) }, ai)).toThrow('"title" is longer than 250');
        expect(() => readDocumentInput({ extraction_id: 0 }, ai)).toThrow('"extraction_id" must be an integer');
        expect(collectionOf(undefined)).toBe('default');
        expect(collectionOf('')).toBe('default');
    });

    it('a search has a query and a question has a question, with an optional k of 1 to 20', () => {
        expect(readQueryInput({ query: 'refund days', k: '3' }, 'query', ai)).toEqual({ text: 'refund days', collection: 'default', k: 3 });
        expect(readQueryInput({ question: 'Why?', collection: 'faq' }, 'question', ai)).toEqual({ text: 'Why?', collection: 'faq', k: null });
        expect(() => readQueryInput({ query: 'x', k: MAX_K + 1 }, 'query', ai)).toThrow('between 1 and 20');
        expect(() => readQueryInput({ question: '' }, 'question', ai)).toThrow('"question" is required');
        expect(new RagRequestError('x').name).toBe('RagRequestError');
    });
});

describe('RAG module: the answers', () => {
    const hit = { chunkId: 9, documentId: 3, source: 'manual.md', title: 'Manual', chunkIndex: 2, content: 'Refunds take 30 days.', score: 0.5, matchedBy: ['keywords', 'vectors'] as Array<'keywords' | 'vectors'> };

    it('documents, hits and answers in snake_case, never the text of a document in a list', () => {
        const document = Object.assign(new RagDocument(), { id: 3, collection: 'faq', source: 'manual.md', title: null, status: 'indexed', revision: 2,
            char_count: 20, chunk_count: 1, error_message: null, extraction_id: null, content: 'secret text', user_id: 'u1' });
        const answer = documentToResponse(document);
        expect(answer).toEqual(expect.objectContaining({ id: 3, status: 'indexed', revision: 2, chunk_count: 1 }));
        expect(answer).not.toHaveProperty('content');
        expect(answer).not.toHaveProperty('user_id');
        expect(hitToResponse(hit, 0)).toEqual({ n: 1, document_id: 3, source: 'manual.md', title: 'Manual', chunk_index: 2, content: 'Refunds take 30 days.', score: 0.5, matched_by: ['keywords', 'vectors'], from_agency: false });
        expect(answerToResponse({
            answer: 'In 30 days [1].', grounded: true, hits: [hit], mode: 'hybrid', model: 'fake-chat', provider: 'fake',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            citations: [{ n: 1, documentId: 3, source: 'manual.md', title: 'Manual', chunkIndex: 2, excerpt: 'Refunds take' }],
        })).toEqual({
            answer: 'In 30 days [1].', grounded: true, mode: 'hybrid', model: 'fake-chat', provider: 'fake',
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
            citations: [{ n: 1, document_id: 3, source: 'manual.md', title: 'Manual', chunk_index: 2, excerpt: 'Refunds take', from_agency: false }],
            sources: [{ n: 1, document_id: 3, source: 'manual.md', chunk_index: 2, score: 0.5, from_agency: false }],
        });
    });
});

describe('RAG module: the status of each error', () => {
    // The method of the controller on a stand-in (a real controller would open the repository of its entity)
    const controller = { httpExec: (reqHandler: any) => reqHandler.getResponse().locals.httpExec, getControllerName: () => 'RAG_CONTROLLER', answerRules: (RagController.prototype as any).answerRules };
    const answer = async (error: unknown) => {
        const res = fakeResponse();
        res.locals.httpExec = new HttpAction(res);
        res.locals.jwtData = { id: 'u1', role: 'CUSTOMER' };
        const reqHandler: any = { getResponse: () => res, getMethod: () => 'ragTest' };
        await (RagController.prototype as any).answerError.call(controller, reqHandler, error);
        return res;
    };

    it('a bad body is 400, a document of nobody 404, a text not ready 409, the module uploads off or a missing model 503', async () => {
        expect((await answer(new RagRequestError('"query" is required'))).statusCode).toBe(400);
        const notFound = await answer(new RagError('NOT_FOUND', 'Document not found'));
        expect(notFound.statusCode).toBe(404);
        expect(notFound.body.info).toBe('Document not found');
        expect((await answer(new RagError('NOT_READY', 'The text is not extracted yet'))).statusCode).toBe(409);
        expect((await answer(new RagError('UNAVAILABLE', 'The text extractions need the module uploads'))).statusCode).toBe(503);
        const model = await answer(new EmbeddingsError('MODEL_MISSING', 'The local embedding model is not in models/x'));
        expect(model.statusCode).toBe(503);
        expect(model.body.info).toContain('models/x');
        // The errors of the AI layer are answered like the AI routes do (402 without credits)
        expect((await answer(new AIError('insufficient_credits', 'Not enough AI credits', { provider: 'fake' }))).statusCode).toBe(402);
        // Without a session (the route never lets it through) the error is still answered
        const res = fakeResponse();
        res.locals.httpExec = new HttpAction(res);
        await (RagController.prototype as any).answerError.call(controller, { getResponse: () => res, getMethod: () => 'ragTest' }, new AIError('unavailable', 'down'));
        expect(res.statusCode).toBe(503);
    });

    it('declares the module: it needs only the queue (the answers check the module ai), its tables belong to the organization, and every client can use it', () => {
        expect(ragModule.dependsOn).toEqual(['queue']);
        expect(ragModule.tenantEntities?.length).toBe(3);
        expect(ragModule.permissions?.[0]).toEqual(expect.objectContaining({ module: 'RAG', grantTo: ['admin', 'client'] }));
        expect(ragModule.auditedActions).toEqual(['rag_document.ingested', 'rag_document.deleted', 'rag_document.sharing_changed', 'rag_document.downloaded']);
    });
});
