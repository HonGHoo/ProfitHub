import { describe, expect, it } from "vitest"
import { rankStoneSources, stoneEquipmentStandardPrice } from "@/calculator/stonePricing"
import type { StoneSourceRow } from "@/calculator/alchemyChain"

it("moves direct offers discounted by at least 20% behind regular rows and before unpriced rows", () => {
  const base: StoneSourceRow = {
    hrid: "equipment", method: "transmute", catalystRankUsed: 0, sourceCount: 1, stonesPerAction: 1,
    buyPrice: 80, marketAsk: 80, costPerStone: 80, craftBreakdown: null, byproductIncome: 0
  }
  const craftDiscount = { ...base, craftCost: 100, costPerStone: 90 }
  const regular = { ...base, marketAsk: 81, buyPrice: 81, costPerStone: 81 }
  const custom = { ...base, customBuyPrice: true }
  const crafted = { ...base, useCraft: true }
  const missing = { ...base, stonesPerAction: 0 }
  const rows = [base, custom, crafted, regular, craftDiscount, missing]
  expect(rankStoneSources(rows, 100)).toEqual([custom, crafted, regular, base, craftDiscount, missing])
  expect(rankStoneSources([craftDiscount, base], -1)).toEqual([base, craftDiscount])
})

describe("equipment standard price", () => {
  it("breaks even after expected stone proceeds, byproducts and extra costs", () => {
    const buyPrice = 100
    const sourceCount = 2
    const stonesPerAction = 0.5
    const extraCost = 30
    const byproducts = 10
    const proceeds = 480
    const costPerStone = (buyPrice * sourceCount + extraCost - byproducts) / stonesPerAction
    const standard = stoneEquipmentStandardPrice({ buyPrice, sourceCount, stonesPerAction, costPerStone }, proceeds)!
    expect(standard).toBe(110)
    expect((standard * sourceCount + extraCost - byproducts) / stonesPerAction).toBe(proceeds)
  })

  it("keeps negative reference prices and returns null for unpriced rows", () => {
    const row = { buyPrice: 10, sourceCount: 1, stonesPerAction: 1, costPerStone: 30 }
    expect(stoneEquipmentStandardPrice(row, 0)).toBe(-20)
    expect(stoneEquipmentStandardPrice(row, -1)).toBeNull()
    expect(stoneEquipmentStandardPrice({ ...row, stonesPerAction: 0 }, 100)).toBeNull()
  })
})
