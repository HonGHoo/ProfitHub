import type { StoneSourceRow } from "@/calculator/alchemyChain"
import * as fs from "node:fs"
import * as path from "node:path"
import { mount } from "@vue/test-utils"
import { beforeAll, expect, it, vi } from "vitest"
import { defineComponent, h, inject, provide } from "vue"

let compute: typeof import("@/calculator/alchemyChain").computeStoneLeaderboard
let Formula: typeof import("@/pages/stone/StoneCostFormula.vue").default
let i18n: typeof import("@/locales").default

beforeAll(async () => {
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
  game.gameData = data
  await new Promise(resolve => setTimeout(resolve, 50))
  game.marketData = await updateMarketData(null, market, data)
  game.clearAllCaches()
  await new Promise(resolve => setTimeout(resolve, 50))
  usePlayerStore(pinia).config = defaultActionConfig("Formula test", "#409eff") as any
  compute = (await import("@/calculator/alchemyChain")).computeStoneLeaderboard
  Formula = (await import("@/pages/stone/StoneCostFormula.vue")).default
  i18n = (await import("@/locales")).default
}, 30000)

function verifyBreakdown(row: StoneSourceRow) {
  const detail = row.actionBreakdown!
  expect(detail).toBeDefined()
  expect(detail.inputs.find(input => input.hrid === row.hrid)?.unitPrice).toBe(row.buyPrice)
  expect(detail.inputs.reduce((sum, item) => sum + item.subtotal, 0)).toBeCloseTo(detail.totalCost, 4)
  expect(detail.byproducts.reduce((sum, item) => sum + item.subtotal, 0)).toBeCloseTo(row.byproductIncome, 4)
  expect(detail.stoneCount * detail.stoneDropRate * detail.successRate).toBeCloseTo(row.stonesPerAction, 10)
  expect((detail.totalCost - row.byproductIncome) / row.stonesPerAction).toBeCloseTo(row.costPerStone, 4)
}

it("reconciles every displayed input and after-tax byproduct with both leaderboard methods", () => {
  for (const sellTaxFactor of [0.96, 1]) {
    for (const includeRare of [true, false]) {
      for (const craftMode of [true, false]) {
        const rows = compute({ catalystRank: -1, sellTaxFactor, includeRare, craftMode }).rows.filter(row => row.stonesPerAction > 0)
        expect(rows.some(row => row.method === "transmute")).toBe(true)
        expect(rows.some(row => row.method === "decompose")).toBe(true)
        rows.forEach(verifyBreakdown)
      }
    }
  }
})

it("贤者路径按腰带威力抵扣自制装备费用和催化剂用量，市场买入不扣招财", async () => {
  const { defaultActionConfig } = await import("@/pinia/stores/player")
  const { runWithPlayerContext } = await import("@/common/apis/player")
  const config = defaultActionConfig("符石", "#409eff")
  const options = { catalystRank: 1, sellTaxFactor: 0.96, includeRare: true, craftMode: true }
  const before = runWithPlayerContext(config, () => compute(options).rows)
  config.specialEquimentMap.set("belt", { type: "belt", hrid: "/items/talisman_belt", enhanceLevel: 0 })
  config.talismans = [{ type: "skilling", modifiers: [
    { hrid: "/talisman_modifiers/prosperity", grade: 3 },
    { hrid: "/talisman_modifiers/conservation", grade: 2 }
  ] }]
  const row = runWithPlayerContext(config, () => compute(options).rows)
    .find(r => r.useCraft && (r.marketAsk ?? 0) > 0 && r.stonesPerAction > 0 && r.craftBreakdown?.prosperityCoin)!
  expect(row).toBeDefined()
  const original = before.find(r => r.hrid === row.hrid)!
  expect(row.craftBreakdown!.prosperityCoin).toBeLessThanOrEqual(row.craftBreakdown!.teaCost)
  expect(original.buyPrice).toBeCloseTo(original.craftBreakdown!.items.reduce((sum, item) => sum + item.subtotal, 0) + original.craftBreakdown!.teaCost, 5)
  expect(row.buyPrice).toBeCloseTo(original.buyPrice - row.craftBreakdown!.prosperityCoin, 5)
  const catalyst = (r: StoneSourceRow) => r.actionBreakdown!.inputs.find(i => i.hrid.includes("catalyst"))!.count
  expect(catalyst(row)).toBeCloseTo(catalyst(original) * (1 - 0.03 * 1.1), 8)
  verifyBreakdown(row)
  const market = runWithPlayerContext(config, () => compute({ ...options, craftMode: false }).rows.find(r => r.hrid === row.hrid))!
  expect(market.buyPrice).toBe(original.marketAsk)
  const wrapper = mount(Formula, { props: { row }, global: { plugins: [i18n] } })
  expect(wrapper.text()).toContain("招财")
  expect(wrapper.text()).toContain("制作茶费")
  wrapper.unmount()
})

it("renders full costs and updates the per-stone equation after a custom equipment price", async () => {
  const options = { catalystRank: 1, sellTaxFactor: 0.96, includeRare: true, craftMode: true }
  const row = compute(options).rows.find(row => row.stonesPerAction > 0 && row.craftBreakdown && row.useCraft)!
  expect(row).toBeDefined()
  const wrapper = mount(Formula, { props: { row }, global: { plugins: [i18n] } })
  expect(wrapper.text()).toContain("制作材料成本")
  expect(wrapper.text()).toContain("单次总投入")
  expect(wrapper.text()).toContain("期望贤者数量")
  expect(wrapper.text()).toContain("副产物抵扣合计")
  expect(wrapper.text()).toContain("贤者成本（单颗净成本）")
  const originalResult = wrapper.find(".formula-result").text()
  const updated = compute({ ...options, sourcePriceOverrides: { [row.hrid]: 123456789 } }).rows.find(item => item.hrid === row.hrid)!
  verifyBreakdown(updated)
  expect(updated.customBuyPrice).toBe(true)
  expect(updated.actionBreakdown!.inputs.find(item => item.hrid === row.hrid)?.unitPrice).toBe(123456789)
  await wrapper.setProps({ row: updated })
  expect(wrapper.text()).toContain("自定义价格")
  expect(wrapper.text()).toContain("123,456,789")
  expect(wrapper.find(".formula-result").text()).not.toBe(originalResult)
  await wrapper.setProps({ row: { ...updated, stonesPerAction: 0, actionBreakdown: undefined } })
  expect(wrapper.text()).toContain("缺少价格或有效产出")
  expect(wrapper.find(".formula-result").exists()).toBe(false)
  wrapper.unmount()
})

it("resets equipment overrides and clears the highlight when material pricing matches the global setting", async () => {
  const { default: StonePage } = await import("@/pages/stone/index.vue")
  const options = { catalystRank: 1, sellTaxFactor: 0.96, includeRare: true, craftMode: true }
  const defaultRows = compute(options).rows.filter(row => row.useCraft && row.craftBreakdown)
  const [first, second] = defaultRows.slice(0, 2)
  const firstMaterial = first.craftBreakdown!.items[0].hrid
  const secondMaterial = second.craftBreakdown!.items[0].hrid
  const overrides = {
    "stone-source-price-overrides": { [first.hrid]: 123, [second.hrid]: 456 },
    "stone-material-price-overrides": { [first.hrid]: { [firstMaterial]: 0 }, [second.hrid]: { [secondMaterial]: 700 } },
    "stone-material-price-status-overrides": { [first.hrid]: { [firstMaterial]: "ASK" }, [second.hrid]: { [secondMaterial]: "BID" } }
  }
  const settings = {
    "stone-catalyst-rank": 1,
    "stone-craft-mode": true,
    "stone-price-override": 250000,
    "stone-fragment-product-price-overrides": { "/items/coin": 123 }
  }
  const stored = { ...settings, ...overrides }
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, JSON.stringify(value))

  const tableRows = Symbol("tableRows")
  const equipmentRows = new Map<string, number>()
  const wrapper = mount(StonePage, {
    global: {
      plugins: [i18n],
      stubs: {
        ActionConfig: true,
        GameInfo: true,
        PriceStatusSelect: true,
        JewelryWageDialog: true,
        ItemIcon: true,
        ElCard: { template: "<section><slot name='header' /><slot /></section>" },
        ElButton: { props: ["disabled"], template: "<button :disabled='disabled'><slot /></button>" },
        ElPopover: { template: "<div><slot name='reference' /><slot /></div>" },
        ElTable: defineComponent({
          props: { data: { type: Array<StoneSourceRow>, default: () => [] } },
          setup(props, { slots }) {
            provide(tableRows, () => props.data.filter(row => row.hrid === first.hrid || row.hrid === second.hrid))
            return () => h("div", slots.default?.())
          }
        }),
        ElTableColumn: defineComponent({
          props: { label: String },
          setup(props, { slots }) {
            const rows = inject<() => StoneSourceRow[]>(tableRows, () => [])
            return () => h("div", rows().map((row) => {
              if (props.label === "装备买价") equipmentRows.set(row.hrid, row.buyPrice)
              return h("div", { "data-equipment": row.hrid }, slots.default?.({ row }))
            }))
          }
        })
      }
    }
  })
  try {
    const resetAll = () => wrapper.findAll("button").find(button => button.text() === "重置全部装备自定义")!
    const resetFirst = () => wrapper.find(`[data-equipment="${first.hrid}"]`).findAll("button").find(button => button.text() === "重置此装备自定义")!
    expect(equipmentRows.get(first.hrid)).toBe(123)
    expect(equipmentRows.get(second.hrid)).toBe(456)

    await resetFirst().trigger("click")
    expect(equipmentRows.get(first.hrid)).toBeCloseTo(first.buyPrice)
    expect(equipmentRows.get(second.hrid)).toBe(456)
    expect(resetFirst().attributes("disabled")).toBeDefined()
    await vi.waitFor(() => {
      for (const [key, value] of Object.entries(overrides)) {
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ [second.hrid]: value[second.hrid] })
      }
    })

    await resetAll().trigger("click")
    expect(equipmentRows.get(second.hrid)).toBeCloseTo(second.buyPrice)
    expect(resetAll().attributes("disabled")).toBeDefined()
    await vi.waitFor(() => {
      for (const key of Object.keys(overrides)) expect(JSON.parse(localStorage.getItem(key)!)).toEqual({})
    })
    for (const [key, value] of Object.entries(settings)) expect(JSON.parse(localStorage.getItem(key)!)).toEqual(value)

    const firstEquipment = () => wrapper.find(`[data-equipment="${first.hrid}"]`)
    const marketSide = (index: number) => firstEquipment().find(".price-status-buttons").findAll("button")[index]
    await marketSide(1).trigger("click")
    expect(firstEquipment().find(".custom-price-name").exists()).toBe(true)
    await marketSide(0).trigger("click")
    expect(firstEquipment().find(".custom-price-name").exists()).toBe(false)
    expect(equipmentRows.get(first.hrid)).toBeCloseTo(first.buyPrice)
    await vi.waitFor(() => {
      expect(JSON.parse(localStorage.getItem("stone-material-price-status-overrides")!)).toEqual({ [first.hrid]: { [firstMaterial]: "ASK" } })
    })
  } finally {
    wrapper.unmount()
    for (const key of Object.keys(stored)) localStorage.removeItem(key)
  }
}, 30000)
