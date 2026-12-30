import type { TalismanCostItem, TalismanMethodRow, TalismanTargetInput } from "@/calculator/talisman"
import type { TalismanModifierDetail } from "~/game"
import { estimateTalismanTarget } from "@/calculator/talisman"
import { getGameDataApi } from "@/common/apis/game"
import { getCraftCostOf } from "@/common/apis/game/craft"

export interface PricedCostItem extends TalismanCostItem {
  /** 买价侧单价；无法定价为 -1 */
  unitPrice: number
  /** 单价 × 数量；无法定价为 -1 */
  coin: number
}

export interface TalismanMethodLine extends TalismanMethodRow {
  expected: PricedCostItem[]
  /** 平均消耗折合金币；有物品无法定价时为 -1 */
  coin: number
}

export interface TalismanEstimateView {
  poolWeight: number
  targetWeight: number
  targetChance: number
  target: TalismanModifierDetail
  rows: TalismanMethodLine[]
}

/**
 * 各方式拿到目标词条的平均消耗，并按买价侧折成金币。
 * 单价沿用站内「买不到就自己造」的口径（getCraftCostOf）。
 * 游戏数据里没有符石表、或目标不在该类型的词条池里时返回 null。
 */
export function estimateTalismanTargetApi(input: TalismanTargetInput): TalismanEstimateView | null {
  const data = getGameDataApi()
  if (!data?.talismanInfo || !data.talismanModifierDetailMap) return null
  const result = estimateTalismanTarget(input, data.talismanInfo, Object.values(data.talismanModifierDetailMap))
  if (!result) return null
  const rows: TalismanMethodLine[] = result.rows.map((row) => {
    const expected: PricedCostItem[] = row.expectedItems.map((item) => {
      const unitPrice = getCraftCostOf(item.itemHrid)
      return { ...item, unitPrice, coin: unitPrice > 0 ? unitPrice * item.count : -1 }
    })
    const coin = expected.length > 0 && expected.every(item => item.coin >= 0) ? expected.reduce((sum, item) => sum + item.coin, 0) : -1
    return { ...row, expected, coin }
  })
  return {
    poolWeight: result.poolWeight,
    targetWeight: result.targetWeight,
    targetChance: result.targetChance,
    target: data.talismanModifierDetailMap[input.targetHrid],
    rows
  }
}
