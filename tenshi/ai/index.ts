/*
    The AI layer of Tenshi (tenshi/ai). Same pattern as the databases:

        IAIProvider (interface)  ←  one adapter per provider  ←  AIProviderFactory (picks it from the config)

    and on top of it AIClient (usage accounting, structured output, tool loop), RAG and agents.
    Import from here: import { getAIClient, Orchestrator, Verifiers } from "tenshi/ai";
    (The RAG works on its tables: ragService() needs the module rag. The embeddings are tenshi/embeddings.)
*/
export * from "tenshi/ai/AITypes";
export * from "tenshi/ai/AIErrors";
export * from "tenshi/ai/AIConfig";
export { AIClient } from "tenshi/ai/AIClient";
export type { AICacheOptions } from "tenshi/ai/AICache";
export type { AICallContext, AIClientOptions, StructuredOptions, StructuredResult } from "tenshi/ai/AIClient";
export { AIProviderFactory, EVERY_PROFILE } from "tenshi/ai/AIProviderFactory";
export { getAIClient, isAIEnabled, resetAI, useUsageRecorder, aiConfigurationWarnings } from "tenshi/ai/AI";

export type { IAIProvider, HttpProviderOptions } from "tenshi/ai/providers/IAIProvider";
export { OpenAICompatibleProvider } from "tenshi/ai/providers/OpenAICompatibleProvider";
export { OllamaProvider } from "tenshi/ai/providers/OllamaProvider";
export { AnthropicProvider } from "tenshi/ai/providers/AnthropicProvider";
export { GeminiProvider } from "tenshi/ai/providers/GeminiProvider";
export { FakeProvider, hashingEmbedding } from "tenshi/ai/providers/FakeProvider";
export type { FakeReply, FakeHandler } from "tenshi/ai/providers/FakeProvider";
export { FallbackProvider } from "tenshi/ai/providers/FallbackProvider";

export { validateJsonSchema, describeSchema } from "tenshi/ai/json/JsonSchema";
export type { JsonSchema } from "tenshi/ai/json/JsonSchema";
export { extractJson } from "tenshi/ai/json/extractJson";
export type { AITool, ApprovalHook, ToolLoopOptions, ToolLoopResult, ToolLoopState, ToolDecision } from "tenshi/ai/tools/ToolLoop";
export { DatabaseUsageRecorder, MemoryUsageRecorder, NoopUsageRecorder, costOf } from "tenshi/ai/usage/UsageRecorder";
export type { IAIUsageRecorder, AIUsageEntry } from "tenshi/ai/usage/UsageRecorder";
export { useCreditMeter, currentCreditMeter, worstCaseInputTokens } from "tenshi/ai/usage/CreditMeter";
export type { IAICreditMeter, AICreditHold, AICallEstimate, AICallOutcome, AICreditBalance } from "tenshi/ai/usage/CreditMeter";

export { chunkText } from "tenshi/ai/rag/TextChunker";
export { RagService, ragService, RagError, NOTHING_FOUND_ANSWER, UNCONFIRMED_ANSWER } from "tenshi/ai/rag/RagService";
export type { RagAnswer, RagCitation, RagSearchResult, IngestInput, IngestResult } from "tenshi/ai/rag/RagService";
export type { RagHit, RagScope, RagSearchMode } from "tenshi/ai/rag/RagTypes";
export { reciprocalRankFusion, keywordTerms, cosineSimilarity } from "tenshi/ai/rag/Retrieval";
export { groundedQuestion, extractCitations, GROUNDED_ANSWER_PROMPT } from "tenshi/ai/rag/GroundedPrompt";

// The registry of versioned prompts, the guardrails and the evals
export { prompts, PromptHandle, resetPromptRegistry } from "tenshi/ai/prompts/PromptRegistry";
export type { PromptSelection, PromptUse, RenderedPrompt } from "tenshi/ai/prompts/PromptRegistry";
export { PromptError, renderTemplate, templateVariables, escapeUntrusted } from "tenshi/ai/prompts/PromptTemplate";
export type { PromptValues } from "tenshi/ai/prompts/PromptTemplate";
export { registerGuardrail, unregisterGuardrail, activeGuardrails } from "tenshi/ai/guardrails/Guardrails";
export { escapeHtml } from "tenshi/ai/guardrails/BuiltInGuardrails";
export { fenceUntrusted, detectInjection } from "tenshi/ai/guardrails/UntrustedContent";
export { redactSensitive, findSensitive } from "tenshi/ai/guardrails/SensitiveData";
export { OWASP_LLM_TOP_10_2026 } from "tenshi/ai/guardrails/GuardrailTypes";
export type { Guardrail, GuardrailFinding, OwaspLlmRisk } from "tenshi/ai/guardrails/GuardrailTypes";

export { runAgent } from "tenshi/ai/agents/Agent";
export type { AgentDefinition, AgentOutput } from "tenshi/ai/agents/Agent";
export { Orchestrator } from "tenshi/ai/agents/Orchestrator";
export type { PipelineStep, RouterOptions, ReviewLoopOptions, ReviewLoopResult, RunResume } from "tenshi/ai/agents/Orchestrator";
export { Verifiers, codeVerifier, llmCritic } from "tenshi/ai/agents/Verifiers";
export type { Verifier, VerifierResult } from "tenshi/ai/agents/Verifiers";
// The runs of agents (jobs of the durable queue with a checkpoint per step)
export { MemoryRunStore, summarize } from "tenshi/ai/agents/RunStore";
export type { IRunStore, RunStep, RunTotals, StepKind, StepStatus } from "tenshi/ai/agents/RunStore";
export { registerAgentRun, agentRunDefinition, registeredAgentRuns } from "tenshi/ai/agents/AgentRuns";
export type { AgentRunDefinition } from "tenshi/ai/agents/AgentRuns";
export { AgentRunService, AgentRunError } from "tenshi/ai/agents/AgentRunService";
export { AGENT_RUN_JOB, handleAgentRunJob } from "tenshi/ai/agents/AgentRunExecutor";
export { superviseAgentRuns } from "tenshi/ai/agents/RunWatchdog";
export { RunPausedError, RunStoppedError } from "tenshi/ai/agents/RunErrors";
export type { PauseReason } from "tenshi/ai/agents/RunErrors";
export { AI_ENTITIES } from "tenshi/ai/entities";
