import {
  CommerceProductSchema,
  productBelongsToDomain,
  type CommerceProduct,
} from "../schemas.js";
import {
  ConversationProductPairSchema,
  ProductImageHttpsUrl,
  type ConversationProductPair,
  type ConversationVerifiedProducts,
} from "./product-image.js";

export type RecoveryReplyBasketPhoto = {
  displayedPairs: [ConversationProductPair];
  verifiedProducts: ConversationVerifiedProducts;
};

export type RecoveryReplyBasketPhotoInput = {
  basket: readonly unknown[];
  savedAt?: string | undefined;
  shopId: string;
  shopDomain: string;
  platform: ConversationVerifiedProducts["platform"];
};

/** Undefined means the host has no more authorized lookup capacity. */
export type ReadRecoveryBasketProduct = (
  pair: ConversationProductPair,
  signal: AbortSignal,
) => Promise<CommerceProduct | null | undefined>;

export type RecoveryReplyBasketPhotoOptions = {
  signal?: AbortSignal | undefined;
  deadlineAt?: number | undefined;
  now?: () => number;
  random?: () => number;
};

export type FindRecoveryReplyBasketPhoto = <Result>(
  attempt: (
    photo: RecoveryReplyBasketPhoto,
    signal: AbortSignal,
  ) => Promise<Result | undefined>,
  options: RecoveryReplyBasketPhotoOptions,
) => Promise<{ photo: RecoveryReplyBasketPhoto; result: Result } | undefined>;

type Candidate = { pair: ConversationProductPair; saved?: CommerceProduct };

async function tryCandidate<T>(signal: AbortSignal, run: () => Promise<T>) {
  if (signal.aborted) return;
  let abort: () => void;
  const stopped = new Promise<undefined>((resolve) => {
    abort = () => resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([run().then((value) => ({ value })), stopped]);
  } catch {
    return;
  } finally {
    signal.removeEventListener("abort", abort!);
  }
}

function basketCandidates(input: RecoveryReplyBasketPhotoInput): Candidate[] {
  const candidates = new Map<string, Candidate>();
  for (const item of input.basket) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const line = item as Record<string, unknown>;
    const pair = ConversationProductPairSchema.safeParse({
      productId: line.productId,
      variantId: line.variantId ?? null,
    });
    if (!pair.success) continue;
    const identity = JSON.stringify(pair.data);
    if (candidates.get(identity)?.saved) continue;
    const saved = CommerceProductSchema.safeParse({
      ...pair.data,
      title:
        typeof line.title === "string" && line.title.trim()
          ? line.title.trim().slice(0, 512)
          : pair.data.productId,
      imageUrl: line.imageUrl,
      observedAt: input.savedAt,
      url: null,
      available: null,
      unitPrice: null,
      currency: null,
      productType: null,
      vendor: null,
    });
    candidates.set(identity, {
      pair: pair.data,
      ...(saved.success &&
      ProductImageHttpsUrl.safeParse(saved.data.imageUrl).success
        ? { saved: saved.data }
        : {}),
    });
  }
  return [...candidates.values()];
}

/** Each call shuffles a fresh copy. Failed candidates are tried at most once. */
export async function findRecoveryReplyBasketPhoto<Result>(
  input: RecoveryReplyBasketPhotoInput & {
    readProduct?: ReadRecoveryBasketProduct | undefined;
  },
  attempt: (
    photo: RecoveryReplyBasketPhoto,
    signal: AbortSignal,
  ) => Promise<Result | undefined>,
  {
    signal,
    deadlineAt,
    now = Date.now,
    random = Math.random,
  }: RecoveryReplyBasketPhotoOptions = {},
): Promise<{ photo: RecoveryReplyBasketPhoto; result: Result } | undefined> {
  if (signal?.aborted) return;
  const candidates = basketCandidates(input);
  for (let index = candidates.length - 1; index > 0; index--) {
    const selected = Math.floor(random() * (index + 1));
    [candidates[index], candidates[selected]] = [
      candidates[selected]!,
      candidates[index]!,
    ];
  }
  let readProduct = input.readProduct;
  for (const [index, { pair, saved }] of candidates.entries()) {
    if (signal?.aborted) return;
    const remaining =
      deadlineAt === undefined ? undefined : Math.floor(deadlineAt - now());
    if (remaining !== undefined && remaining <= 0) return;
    const signals = signal ? [signal] : [];
    if (remaining !== undefined) {
      const share = Math.max(
        1,
        Math.floor(remaining / (candidates.length - index)),
      );
      signals.push(AbortSignal.timeout(share));
    }
    const attemptSignal = AbortSignal.any(signals);
    let product = saved;
    if (!product && readProduct) {
      const read = readProduct;
      const outcome = await tryCandidate(attemptSignal, () =>
        read(pair, attemptSignal),
      );
      const fresh = outcome?.value;
      if (outcome && fresh === undefined) readProduct = undefined;
      if (
        fresh &&
        fresh.productId === pair.productId &&
        fresh.variantId === pair.variantId &&
        productBelongsToDomain(fresh, input.shopDomain) &&
        ProductImageHttpsUrl.safeParse(fresh.imageUrl).success
      )
        product = fresh;
    }
    if (!product || attemptSignal.aborted) continue;
    const photo: RecoveryReplyBasketPhoto = {
      displayedPairs: [pair],
      verifiedProducts: {
        shopId: input.shopId,
        platform: input.platform,
        products: [product],
      },
    };
    const outcome = await tryCandidate(attemptSignal, () =>
      attempt(photo, attemptSignal),
    );
    if (outcome?.value !== undefined && !attemptSignal.aborted)
      return { photo, result: outcome.value };
  }
}

/** Compatibility adapter for callers that only need photo metadata. */
export async function resolveRecoveryReplyBasketPhoto(
  input: RecoveryReplyBasketPhotoInput & {
    hasPresentedProducts: boolean;
    readProduct?: (
      pair: ConversationProductPair,
    ) => Promise<CommerceProduct | null | undefined>;
  },
) {
  if (input.hasPresentedProducts) return;
  const keepOrder = { random: () => 1 - Number.EPSILON };
  const saved = await findRecoveryReplyBasketPhoto(
    { ...input, readProduct: undefined },
    async (photo) => photo,
    keepOrder,
  );
  return (
    saved?.photo ??
    (input.readProduct
      ? (
          await findRecoveryReplyBasketPhoto(
            input,
            async (photo) => photo,
            keepOrder,
          )
        )?.photo
      : undefined)
  );
}
