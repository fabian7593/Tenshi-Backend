import { AiUsage } from "tenshi/ai/entities/AiUsage";
import { AiConversation } from "tenshi/ai/entities/AiConversation";
import { AiMessage } from "tenshi/ai/entities/AiMessage";
import { AiRun } from "tenshi/ai/entities/AiRun";
import { AiRunStep } from "tenshi/ai/entities/AiRunStep";
import { AiFeedback } from "tenshi/ai/entities/AiFeedback";
import { AiConversationShare } from "tenshi/ai/entities/AiConversationShare";
import { AiInstruction } from "tenshi/ai/entities/AiInstruction";
import { AiTask } from "tenshi/ai/entities/AiTask";
import { AiModelExam } from "tenshi/ai/entities/AiModelExam";
import { AiMemory } from "tenshi/ai/entities/AiMemory";
import { AiMemorySwitch } from "tenshi/ai/entities/AiMemorySwitch";

export { AiUsage, AiConversation, AiMessage, AiRun, AiRunStep, AiFeedback, AiConversationShare, AiInstruction, AiModelExam, AiTask, AiMemory, AiMemorySwitch };

/**
 * The entities of the module ai (tenshi/migrations/ai/1795478400400-AiCore.ts). The documents and chunks
 * of the RAG are the module rag (tenshi/entity/RagDocument.ts, RagChunk.ts).
 */
export const AI_ENTITIES = [AiUsage, AiConversation, AiMessage, AiRun, AiRunStep, AiFeedback, AiConversationShare, AiInstruction, AiModelExam, AiTask, AiMemory, AiMemorySwitch];
