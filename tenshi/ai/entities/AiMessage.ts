import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * The kinds of messages of a conversation. Only "message" and "run_partial" are sent to a
 * model as the history of a chat; the others are the record of a run of agents that the user sees.
 */
export type AiMessageKind = "message" | "stopped" | "replaced" | "run_partial" | "run_pause" | "run_decision" | "run_error";

/** One message of a conversation (table ai_messages): what the user wrote, what the model answered, or a moment of a run. */
@Entity("ai_messages")
@Index("IDX_ai_messages_conversation", ["conversation_id", "id"])
@Index("IDX_ai_messages_run", ["run_id"])
export class AiMessage {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** ai_conversations.id */
  @Column({ type: "varchar", length: 36 })
  conversation_id: string;

  /** "user" or "assistant" */
  @Column({ type: "varchar", length: 20 })
  role: string;

  /**
   * "message" (a chat message, the input or the answer of a run), "stopped" (3.1.6: an answer of the chat
   * the person stopped: what was generated until then), "replaced" (3.1.15: an answer the person asked again,
   * "Another answer": kept for the record, never shown or sent to the model), "run_partial" (the partial
   * answer of a run that was closed), "run_pause" (why a run stopped and what it asks),
   * "run_decision" (what the user chose: continue, approve, close, cancel...) or "run_error"
   */
  @Column({ type: "varchar", length: 20, default: "message" })
  kind: string;

  /** The run of agents the message belongs to (ai_runs.id), null for the chat */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  run_id: string | null;

  @Column({ type: "mediumtext" })
  content: string;

  /** Tokens of the call that produced the message (assistant messages) */
  @Column({ type: "int", unsigned: true, default: 0 })
  input_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  output_tokens: number;

  /** 3.1.15: the AI credits this answer was charged (module credits; 0 when nothing was charged) */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  /** The model that answered (assistant messages) */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  model: string | null;

  /** 3.1.10: the provider of that model, the level of AI and the prompt (key and version) of the answer, for its feedback */
  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  provider: string | null;

  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  tier: string | null;

  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  prompt_key: string | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  prompt_version: number | null;

  /** 3.1.9: the citations of an answer that read sources or attachments (JSON, as the API answers them); null otherwise */
  @Column({ type: "text", nullable: true, default: null })
  citations: string | null;

  /** 3.1.19: what an answer used ("sources,general,web": the files, the knowledge of the model, the web); null before 3.1.19 */
  @Column({ type: "varchar", length: 40, nullable: true, default: null })
  knowledge: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
