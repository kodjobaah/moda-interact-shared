export {
  InitialOutreachEvaluationInputSchema,
  InitialOutreachEvaluationResultSchema,
} from "./contracts.js";
export type {
  InitialOutreachEvaluationInput,
  InitialOutreachEvaluationResult,
  InitialOutreachPorts,
  InitialOutreachToolCall,
} from "./contracts.js";
export {
  InitialOutreachRenderInputSchema,
  InitialOutreachRenderResultSchema,
  SavedOutreachItemsSchema,
} from "./template-contracts.js";
export type {
  InitialOutreachRenderInput,
  InitialOutreachRenderResult,
  SavedInitialOutreachRenderInput,
} from "./template-contracts.js";
export {
  evaluateInitialOutreach,
  evaluateInitialOutreachPreview,
} from "./evaluate.js";
export { fingerprintInitialOutreachBasket } from "./reconcile.js";
export {
  evaluatePurchaseDiscount,
  requiresCheckoutValidation,
} from "./eligibility.js";
export { selectInitialOutreachOffers } from "./combinations.js";
export { renderInitialOutreachPreview, renderSavedInitialOutreachPreview } from "./render.js";
export {
  selectRecoveryAssignment,
  selectGreetingCandidates,
} from "./selection.js";

export {
  PreparedOutreachBrandSchema,
  PreparedOutreachBrandMediaSchema,
  PreparedOutreachBrandMediaItemSchema,
} from "./template-contracts.js";
export type {
  PreparedOutreachBrand,
  PreparedOutreachBrandMedia,
  PreparedOutreachBrandMediaItem,
} from "./template-contracts.js";

export {
  StudioOutreachTemplateSchema,
  StudioInitialOutreachRenderInputSchema,
  StudioInitialOutreachRenderResultSchema,
  ComponentSchema,
  FrozenBindingsSchema,
} from "./template-contracts.js";
export type {
  StudioOutreachTemplate,
  StudioInitialOutreachRenderInput,
  StudioInitialOutreachRenderResult,
} from "./template-contracts.js";
export { renderStudioInitialOutreachPreview } from "./render.js";
export { selectSendableOutreachOffer } from "./sendable-offer.js";
export type { SendableOutreachOffer } from "./sendable-offer.js";
export { purposeFor } from "./selection.js";

export {
  customerOutreachLocale,
  proactiveOutreachLanguageOrder,
  supportedOutreachLocale,
} from "./recipient-language.js";
export { readInitialOutreachProductBatches } from "./product-batches.js";
