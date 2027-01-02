/**
 * The most the SDK swaps with the provider to pay an amount its coins may not add up to. Follows
 * `LeafManager`: an exact fit, largest coins first, and otherwise the smallest coins that cover it.
 */
export function maxSwapSats(coins: number[], { expectedSats, mostSats }: { expectedSats: number | null; mostSats: number }): number {
  const ascending = [...coins].sort((a, b) => a - b);
  if (expectedSats !== null && addsUpTo(ascending, expectedSats)) return 0;

  let swapped = 0;
  for (const coin of ascending) {
    if (swapped >= mostSats) break;
    swapped += coin;
  }
  return swapped;
}

function addsUpTo(ascending: number[], sats: number): boolean {
  return ascending.reduceRight((missing, coin) => (coin <= missing ? missing - coin : missing), sats) === 0;
}
