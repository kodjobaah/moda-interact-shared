import { z } from "zod";
import { isNativeToolCallId } from "../runner/tool-transcript.js";
import { CommerceToolInputs, type CommerceDiscountDetails } from "../schemas.js";
import {
  CheckoutChoiceSchema,
  type InitialOutreachEvaluationInput,
} from "./contracts.js";
import { requiresCheckoutValidation, type ObservedDiscount } from "./eligibility.js";
import type { OutreachExecution } from "./evaluation-execution.js";
import { composeInitialOutreachInstructions } from "./instructions.js";
import {
  describeOfferRequest,
  InvalidInitialOutreachOfferRequest,
} from "./offer-request-diagnostic.js";
import { OutreachRefusal, type reconcileLines } from "./reconcile.js";

export type CandidateDetailsResult =
  | {
      status: "OK";
      data: { details: CommerceDiscountDetails | null };
      renderedText: string;
    }
  | {
      status: "ERROR";
      code: "DEADLINE" | "UNAVAILABLE";
      retryable: false;
    };

type OfferObservations = {
  observed: ReadonlyMap<string, ObservedDiscount>;
  unavailableCandidates: ReadonlySet<string>;
  readCandidateDetails(
    id: string,
    option: CommerceDiscountDetails["offer"],
  ): Promise<CandidateDetailsResult>;
};

const firstDiscountPage = {
  limit: CommerceToolInputs.commerce_get_discount_options.parse({}).limit,
  cursor: null,
};
const ModelStepSchema = z.strictObject({
  // Each provider call counts against the evaluation budget.
  calls: z
    .array(
      z.strictObject({
        id: z.string().refine(isNativeToolCallId).optional(),
        name: z.string().min(1).max(128),
        arguments: z.unknown(),
      }),
    )
    .min(1),
  outputTokens: z.number().int().nonnegative().safe(),
  text: z.string().max(16000).optional(),
  providerSummary: z
    .strictObject({
      finishReason: z
        .enum(["stop", "length", "tool_calls", "content_filter", "other"])
        .optional(),
      reasoningTokens: z.number().int().nonnegative().safe().optional(),
      hasVisibleText: z.boolean(),
      hasReasoningBlocks: z.boolean(),
      contentKind: z.enum([
        "missing",
        "plain_text",
        "typed_blocks",
        "non_text_blocks",
      ]),
    })
    .optional(),
});

export async function discoverModelOffers(
  input: InitialOutreachEvaluationInput,
  lines: ReturnType<typeof reconcileLines>["lines"],
  execution: OutreachExecution,
  { observed, unavailableCandidates, readCandidateDetails }: OfferObservations,
) {
  const history: unknown[] = [];
  const options = new Map<string, CommerceDiscountDetails["offer"]>();
  let incomplete = false;
  let tokens = 0;
  let modelStep = 0;
  let nextCursor: string | null = null;
  let optionsRead = false;
  const seen = new Set<string>();
  let choice: z.infer<typeof CheckoutChoiceSchema> | null = null;
  function rejectRequest(
    call: { name: string; arguments: unknown },
    reason: string,
    error?: z.ZodError,
  ): never {
    throw new InvalidInitialOutreachOfferRequest(
      call.name,
      describeOfferRequest(call.arguments, modelStep, reason, undefined, error),
    );
  }
  function rememberRequest(
    call: { name: string; arguments: unknown },
    effectiveArguments: unknown,
  ) {
    const key = JSON.stringify([call.name, effectiveArguments]);
    if (seen.has(key)) rejectRequest(call, "REPEATED_REQUEST");
    seen.add(key);
  }
  while (!choice) {
    if (tokens >= input.limits.outputTokens)
      throw new OutreachRefusal("BUDGET_EXHAUSTED");
    modelStep = execution.beginModelStep();
    const step = ModelStepSchema.parse(
      await execution.invokeModel(() => ({
        instructions: [
          ...composeInitialOutreachInstructions({
            platformInstructions: input.instructions.platformText,
            merchantInstructions: input.instructions.merchantText,
            publishedBehaviourPrompt: input.instructions.purposeText,
          }),
          "Only choose checkout discounts from current typed observations. Request discount options before reading details. The first options request uses the default page. Copy the exact cursor from the preceding options result for each later page. You may propose an active offer when basket applicability is unknown; checkout will validate it. Exclude offers known not to apply. Never search or select alternative products.",
        ],
        context: {
          platform: input.platform,
          mode: input.policy.mode,
          lines,
          merchantPreferences: input.instructions.merchantText,
        },
        history: [],
        messages: history,
        tools: [
          ...(
            [
              "commerce_get_discount_options",
              "commerce_get_discount_details",
            ] as const
          ).map((name) => ({
            name,
            description: "Read current checkout discount facts.",
            inputSchema: z.toJSONSchema(CommerceToolInputs[name]),
          })),
          {
            name: "submitInitialOutreachOffer",
            description:
              "Submit checkout-only identifiers for validation.",
            inputSchema: z.toJSONSchema(CheckoutChoiceSchema),
          },
        ],
        maxOutputTokens: input.limits.outputTokens - tokens,
      })),
    );
    tokens += step.outputTokens;
    if (tokens > input.limits.outputTokens)
      throw new OutreachRefusal("BUDGET_EXHAUSTED");
    for (const call of step.calls) {
      const rawChoice = call.arguments as {
        kind?: unknown;
      } | null;
      if (rawChoice?.kind === "ALTERNATIVE_PRODUCT_PROMOTION")
        throw new OutreachRefusal("OUTSIDE_CHECKOUT");
      if (call.name === "submitInitialOutreachOffer") {
        if (step.calls.length !== 1 || !optionsRead)
          rejectRequest(
            call,
            !optionsRead ? "SUBMISSION_BEFORE_OPTIONS" : "SUBMISSION_WITH_OTHER_CALLS",
          );
        const selected = CheckoutChoiceSchema.safeParse(call.arguments);
        if (!selected.success) rejectRequest(call, "INVALID_ARGUMENTS", selected.error);
        choice = selected.data;
        if (
          choice.kind === "CHECKOUT_DISCOUNT" &&
          choice.offerIds.some((id) => !options.has(id))
        ) rejectRequest(call, "UNVERIFIED_OFFER_ID");
        if (
          choice.kind === "NO_VERIFIED_OFFER" &&
          !incomplete &&
          options.size === 1 &&
          observed.size === 0
        ) {
          const option = options.values().next().value!;
          await readCandidateDetails(option.offerId, option);
        }
        break;
      }
      if (
        call.name !== "commerce_get_discount_options" &&
        call.name !== "commerce_get_discount_details"
      )
        throw new OutreachRefusal("OUTSIDE_CHECKOUT");
      if (call.name === "commerce_get_discount_options") {
        const requested = CommerceToolInputs.commerce_get_discount_options.safeParse(
          call.arguments,
        );
        let args: z.infer<typeof CommerceToolInputs.commerce_get_discount_options> =
          firstDiscountPage;
        if (optionsRead) {
          if (!requested.success)
            rejectRequest(call, "INVALID_ARGUMENTS", requested.error);
          args = requested.data;
          if (nextCursor === null || args.cursor !== nextCursor)
            rejectRequest(call, "INVALID_PAGINATION_CURSOR");
        } else if (
          !requested.success ||
          requested.data.limit !== firstDiscountPage.limit ||
          requested.data.cursor !== firstDiscountPage.cursor
        ) {
          const reason = !requested.success ? "INVALID_ARGUMENTS" :
            requested.data.cursor ? "INVALID_FIRST_PAGE_CURSOR" : "FIRST_PAGE_DEFAULTS";
          execution.log({
            reasonCode: reason === "FIRST_PAGE_DEFAULTS" ? null : "INVALID_RESULT",
            toolName: call.name,
            offerRequest: describeOfferRequest(
              call.arguments,
              modelStep,
              reason,
              firstDiscountPage,
              requested.success ? undefined : requested.error,
            ),
          });
        }
        rememberRequest(call, args);
        const output = await execution.tool(call.name, args);
        if ("outcome" in output)
          throw new OutreachRefusal("PROVIDER_UNAVAILABLE");
        if (output.mode !== input.policy.mode)
          throw new OutreachRefusal("IDENTITY_MISMATCH");
        for (const offer of output.offers) {
          if (
            options.has(offer.offerId) &&
            JSON.stringify(options.get(offer.offerId)) !==
              JSON.stringify(offer)
          )
            throw new OutreachRefusal("CURRENT_FACTS_CHANGED");
          options.set(offer.offerId, offer);
        }
        optionsRead = true;
        nextCursor = output.cursor ?? null;
        incomplete = output.truncated || nextCursor !== null;
        history.push({
          tool: call.name,
          result: {
            contractVersion: "commerce.v1",
            status: "OK",
            data: output,
            renderedText: "Verified checkout discount options",
          },
        });
      } else {
        if (
          step.calls.length === 1 &&
          !incomplete &&
          options.size === 1 &&
          call.arguments !== null &&
          typeof call.arguments === "object" &&
          !Array.isArray(call.arguments) &&
          Object.keys(call.arguments).length === 0
        ) {
          const option = options.values().next().value!;
          await readCandidateDetails(option.offerId, option);
          choice = {
            kind: "CHECKOUT_DISCOUNT",
            offerIds: [option.offerId],
          };
          break;
        }
        const requested = CommerceToolInputs.commerce_get_discount_details.safeParse(
          call.arguments,
        );
        if (!requested.success) rejectRequest(call, "INVALID_ARGUMENTS", requested.error);
        const args = requested.data;
        rememberRequest(call, args);
        const option = options.get(args.offerId);
        if (!optionsRead || !option)
          rejectRequest(call, "UNVERIFIED_OFFER_ID");
        const result = await readCandidateDetails(args.offerId, option);
        history.push({
          tool: call.name,
          result: {
            contractVersion: "commerce.v1",
            ...result,
          },
        });
      }
    }
    if (optionsRead && !incomplete && options.size === 0)
      choice = { kind: "NO_VERIFIED_OFFER" };
  }
  const availableChoices =
    choice.kind === "CHECKOUT_DISCOUNT"
      ? choice.offerIds.filter((id) => !unavailableCandidates.has(id))
      : [];
  const useSubmittedChoice =
    availableChoices.length > 0 ||
    (choice.kind === "CHECKOUT_DISCOUNT" && unavailableCandidates.size === 0);
  return {
    proposedOfferIds: useSubmittedChoice
      ? availableChoices
      : [...observed.values()]
          .filter(
            (o) =>
              o.eligibility.verdict === "SUPPORTED" ||
              requiresCheckoutValidation(o.eligibility),
          )
          .map((o) => o.offer.offerId)
          .sort(),
    discoveryIncomplete: incomplete || unavailableCandidates.size > 0,
  };
}
