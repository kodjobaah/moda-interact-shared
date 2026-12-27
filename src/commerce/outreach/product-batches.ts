const PARALLEL_PRODUCT_READS = 4;

/** Run separate, read-only lookups in small groups and preserve request order. */
export async function readInitialOutreachProductBatches<Item, Result>(
  items: readonly Item[],
  read: (item: Item, index: number) => Promise<Result>,
  onFailure?: (item: Item) => void,
): Promise<Result[]> {
  const results: Result[] = [];
  for (let start = 0; start < items.length; start += PARALLEL_PRODUCT_READS) {
    const batch = items.slice(start, start + PARALLEL_PRODUCT_READS);
    const settled = await Promise.allSettled(
      batch.map((item, index) => read(item, start + index)),
    );
    for (const [index, result] of settled.entries()) {
      if (result.status === "rejected") {
        onFailure?.(batch[index]!);
        throw result.reason;
      }
      results.push(result.value);
    }
  }
  return results;
}
