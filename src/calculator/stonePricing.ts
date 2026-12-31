import type { StoneSourceRow } from "./alchemyChain"

/** Invert the net-cost equation, allowing more than one equipment per action. */
export function stoneEquipmentStandardPrice(row: Pick<StoneSourceRow, "buyPrice" | "sourceCount" | "stonesPerAction" | "costPerStone">, stoneProceeds: number): number | null {
  if (stoneProceeds < 0 || row.stonesPerAction <= 0 || row.sourceCount <= 0) return null
  return row.buyPrice + (stoneProceeds - row.costPerStone) * row.stonesPerAction / row.sourceCount
}

/** 保留各组内原有的单颗净成本顺序。 */
export function rankStoneSources(rows: readonly StoneSourceRow[], stoneProceeds: number) {
  const regular: StoneSourceRow[] = []
  const lowOffers: StoneSourceRow[] = []
  const unpriced: StoneSourceRow[] = []
  for (const row of rows) {
    if (row.stonesPerAction <= 0) {
      unpriced.push(row)
      continue
    }
    const ask = row.marketAsk
    if (!row.useCraft && !row.customBuyPrice && ask != null && ask >= 0) {
      const reference = Math.max(row.craftCost ?? -1, stoneEquipmentStandardPrice(row, stoneProceeds) ?? -1)
      if (reference > 0 && ask <= reference * 0.8) {
        lowOffers.push(row)
        continue
      }
    }
    regular.push(row)
  }
  return [...regular, ...lowOffers, ...unpriced]
}
