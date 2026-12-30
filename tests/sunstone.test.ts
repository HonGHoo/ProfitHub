import * as fs from "node:fs"
import * as path from "node:path"
import { expect, it } from "vitest"
import { nextTick } from "vue"

it("restores alchemy buffs on cold start with retired moo_card and reconciles Sunstone against the homepage", async () => {
  const fakeReq = (result: unknown) => {
    const request: any = { result, error: null }
    setTimeout(() => request.onsuccess?.({ target: request }), 0)
    return request
  }
  const store = { get: () => fakeReq(undefined), put: () => fakeReq(undefined), delete: () => fakeReq(undefined) }
  const db = { transaction: () => ({ objectStore: () => store }), close: () => {} }
  ;(globalThis as any).indexedDB = { open: () => fakeReq(db) }

  const { pinia } = await import("@/pinia")
  const { setActivePinia } = await import("pinia")
  const { useGameStore, updateMarketData } = await import("@/pinia/stores/game")
  const { usePlayerStore, defaultActionConfig } = await import("@/pinia/stores/player")
  const data = JSON.parse(fs.readFileSync(path.join(process.cwd(), "public/data/data.json"), "utf8"))
  const market = JSON.parse(fs.readFileSync(path.join(process.cwd(), "public/data/market.json"), "utf8"))
  setActivePinia(pinia)
  const game = useGameStore(pinia)


  const { PriceStatus } = await import("@/pinia/stores/game")
  game.buyStatus = PriceStatus.BID
  game.sellStatus = PriceStatus.ASK
  // Only the used side of each quote is from the screenshot. Keep the opposite side distinct.
  const bids = { sunstone: 400000, catalyst_of_transmutation: 9520, wisdom_tea: 1794, efficiency_tea: 2880, catalytic_tea: 3072 }
  const asks = { star_fragment: 9280, moonstone: 37760, philosophers_stone: 490000000, alchemy_essence: 544 }
  for (const [id, b] of Object.entries(bids)) market.marketData["/items/" + id] = { 0: { a: b + 100, b } }
  for (const [id, a] of Object.entries(asks)) market.marketData["/items/" + id] = { 0: { a, b: a - 100 } }
  data.openableLootDropMap["/items/large_artisans_crate"] = [{ itemHrid: "/items/coin", minCount: 784000, maxCount: 784000, dropRate: 1 }]
  // Represent aggregate stats with one fixture item. The screenshot doesn't specify the entire loadout.
  data.itemDetailMap["/items/eye_watch"].equipmentDetail.noncombatStats = {
    alchemySpeed: 1.7848,
    alchemyEfficiency: 1.5855 - 0.8 - 0.1181,
    alchemyRareFind: 0.000707 * 2880 - 1,
    alchemyEssenceFind: 0.180861 * 18 / 1.7 - 1
  }
  game.gameData = data
  const config = defaultActionConfig("H", "#409eff")
  game.gameData = null
  for (const c of config.actionConfigMap.values()) {
    c.houseLevel = 0
    c.tool.hrid = undefined
  }
  config.actionConfigMap.get("alchemy")!.playerLevel = 150
  for (const eq of config.specialEquimentMap.values()) eq.hrid = undefined
  config.specialEquimentMap.set("off_hand", { type: "off_hand", hrid: "/items/eye_watch", enhanceLevel: 0 })
  config.specialEquimentMap.set("pouch", { type: "pouch", hrid: "/items/guzzling_pouch", enhanceLevel: 18 })
  config.specialEquimentMap.set("belt", { type: "belt", hrid: "/items/orions_belt_refined", enhanceLevel: 0 })
  config.talismans = [{ type: "skilling", modifiers: [{ hrid: "/talisman_modifiers/conservation", grade: 6 }] }]
  config.communityBuffMap.set("moo_card", { type: "moo_card", hrid: "/community_buff_types/moo_card", level: 1 })
  usePlayerStore(pinia).config = config
  const { computeStoneLeaderboard } = await import("@/calculator/alchemyChain")
  const { TransmuteCalculator } = await import("@/calculator/alchemy")
  game.gameData = data
  await nextTick()
  game.marketData = await updateMarketData(null, market, data)
  await nextTick()

  const hrid = "/items/sunstone"
  const options = { catalystRank: 1, includeRare: true, sellTaxFactor: 1 }
  const home = new TransmuteCalculator({ hrid, ...options })
  home.setSellTaxFactor(1)
  home.run()
  expect(home.successRate).toBeCloseTo(0.604525, 8)
  expect(home.efficiency).toBeCloseTo(2.5855, 6)
  expect(home.speed).toBeCloseTo(2.7848, 6)
  expect(home.result.profitPH).toBeCloseTo(19486576.26, 1)
  for (const craftMode of [false, true]) {
    const result = computeStoneLeaderboard({ ...options, craftMode })
    const row = result.rows.find(r => r.hrid === hrid)!
    expect(row.buyPrice).toBe(400000)
    expect(result.stoneBid).toBe(490000000)
    expect(row.sourceCount).toBeCloseTo(0.728568275, 9)
    expect(row.actionBreakdown!.inputs.find(i => i.hrid === "/items/catalyst_of_transmutation")!.count).toBeCloseTo(0.545716808, 9)
    expect(row.byproductIncome).toBeCloseTo(21525.715584, 5)
    expect(row.costPerStone).toBeCloseTo(465128028.11, 1)
    expect((result.stoneBid - row.costPerStone) * row.stonesPerAction * row.actionBreakdown!.actionsPH).toBeCloseTo(home.result.profitPH, 5)
  }
}, 60000)
