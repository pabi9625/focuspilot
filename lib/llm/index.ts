// All AI calls go through this module (CLAUDE.md, FR-AI7).
export * from './types';
export * from './providers';
export * from './redact';
export * from './hosts';
export { KeyStore, keyStore, LLM_KEYS, type StorageArea } from './keystore';
export { createModel, defineTool, generate, stream, LlmError } from './client';
export type { CallOptions, LlmResult, LlmStreamPart, LlmToolCall, ModelMessage, ToolSet } from './client';
export type { LanguageModel } from 'ai';
export { testProvider } from './test-on-save';
