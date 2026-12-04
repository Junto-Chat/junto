/**
 * ADR 0050: OpenRouter's live model list for the model picker. Four public lists (no key needed): chat
 * models, and the dedicated image, video and speech APIs. Fetched by the app (the browser's CSP only
 * allows our own origin) and cached for an hour.
 */
export { createOpenRouterModels } from '@junto/shared';
