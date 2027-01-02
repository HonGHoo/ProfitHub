<script lang="ts" setup>
import ItemIcon from "@@/components/ItemIcon/index.vue"
import { useMemory } from "@@/composables/useMemory"
import * as Format from "@@/utils/format"
import { Close, CopyDocument, Warning } from "@element-plus/icons-vue"
import { ElMessage } from "element-plus"
import { computed, ref, watch } from "vue"
import { useI18n } from "vue-i18n"
import { TransmuteCalculator } from "@/calculator/alchemy"
import { computeStoneLeaderboard, type StoneLeaderboardResult, type StoneSourceRow } from "@/calculator/alchemyChain"
import { rankStoneSources, stoneEquipmentStandardPrice } from "@/calculator/stonePricing"
import { getActionDetailOf, getGameDataApi, getItemDetailOf, getPriceOf } from "@/common/apis/game"
import { getProsperityCoinOf, isMaterialPriceSelectionAvailable, type MaterialPriceSelection } from "@/common/apis/game/craft"
import { getBeltStateOf, getBuffOf, getTalismanStatOf, runWithPlayerContext } from "@/common/apis/player"
import { usePriceStatus } from "@/common/composables/usePriceStatus"
import { NO_TAX_FACTOR, SELL_TAX_FACTOR } from "@/common/constants/market"
import { formatPriceInput, parsePriceInput } from "@/common/utils/priceInput"
import { PriceStatus, useGameStore } from "@/pinia/stores/game"
import { usePlayerStore } from "@/pinia/stores/player"
import ActionConfig from "../dashboard/components/ActionConfig.vue"
import GameInfo from "../dashboard/components/GameInfo.vue"
import PriceStatusSelect from "../dashboard/components/PriceStatusSelect.vue"
import JewelryWageDialog from "./JewelryWageDialog.vue"
import StoneCostFormula from "./StoneCostFormula.vue"

const { t } = useI18n()

const catalystRank = useMemory("stone-catalyst-rank", -1)
const includeTax = useMemory("stone-include-tax", true)
const includeRare = useMemory("stone-include-rare", true)
const craftMode = useMemory("stone-craft-mode", false)
const stonePriceOverride = useMemory("stone-price-override", null as number | null)
const fragmentProductPriceOverrides = useMemory("stone-fragment-product-price-overrides", {} as Record<string, number>)
const materialPriceStatusOverrides = useMemory("stone-material-price-status-overrides", {} as Record<string, Record<string, MaterialPriceSelection>>, 0)
const materialPriceOverrides = useMemory("stone-material-price-overrides", {} as Record<string, Record<string, number>>, 0)
const materialPriceInputs = ref<Record<string, string>>({})
const sourcePriceOverrides = useMemory("stone-source-price-overrides", {} as Record<string, number>, 0)
const sourcePriceInputs = ref<Record<string, string>>({})
// 旧选项迁移到市场左/右与自制左/右。
const migratedMaterialPrices = Object.fromEntries(Object.entries(materialPriceStatusOverrides.value as Record<string, Record<string, string>>).map(([source, materials]) => [
  source,
  Object.fromEntries(Object.entries(materials).map(([material, status]) => [
    material,
    status === PriceStatus.ASK_LOW
      ? PriceStatus.ASK
      : status === PriceStatus.BID_HIGH
        ? PriceStatus.BID
        : status === "ASK_1" || status === "CRAFT"
          ? "CRAFT_ASK"
          : status === "BID_1" ? "CRAFT_BID" : status
  ]))
])) as Record<string, Record<string, MaterialPriceSelection>>
if (JSON.stringify(migratedMaterialPrices) !== JSON.stringify(materialPriceStatusOverrides.value)) {
  materialPriceStatusOverrides.value = migratedMaterialPrices
}
const STONE_HRID = "/items/philosophers_stone"
const FRAGMENT_HRID = "/items/crushed_philosophers_stone"

const onPriceStatusChange = usePriceStatus("stone-price-status")
function handlePriceStatusChange() {
  onPriceStatusChange()
  // 立即 compute 会读到尚未刷新的旧价格状态（全局 status 由异步 watcher 更新），
  // 真正的重算交给下面的 statuses watcher，保证按新设置取价
}

const gameStore = useGameStore()
const playerStore = usePlayerStore()
const actionConfig = ref<InstanceType<typeof ActionConfig>>()
const belt = computed(() => {
  if (!gameStore.gameData) return null
  const equipped = playerStore.config.specialEquimentMap.get("belt")
  const state = getBeltStateOf(playerStore.config)
  if (!equipped?.hrid || !state) return null
  return {
    ...state,
    hrid: equipped.hrid,
    level: equipped.enhanceLevel ?? 0,
    prosperity: getTalismanStatOf("Prosperity"),
    conservation: getTalismanStatOf("Conservation")
  }
})
const stoneResult = ref<StoneLeaderboardResult | null>(null)
const jewelryDialogVisible = ref(false)
const stonePriceInput = ref("")
const productPriceInputs = ref<Record<string, string>>({})
const hoveredCostHrid = ref<string | null>(null)
const pinnedCostHrid = ref<string | null>(null)
const formulaVisibleHrids = ref<Set<string>>(new Set())
let costHideTimer: ReturnType<typeof setTimeout> | undefined

// 价差口径（利润）：卖出一颗贤者之石的税后到手价 − 单颗净成本。
// 计税时石头与副产物均按市场税率折算到手价。
const stonePrice = computed(() => {
  const custom = stonePriceOverride.value
  return typeof custom === "number" && Number.isFinite(custom) && custom >= 0 ? custom : stoneResult.value?.stoneBid ?? -1
})
const stoneBidAfterTax = computed(() => stonePrice.value < 0 ? -1 : stonePrice.value * (includeTax.value ? SELL_TAX_FACTOR : NO_TAX_FACTOR))
const rankedRows = computed(() => rankStoneSources(stoneResult.value?.rows ?? [], stoneBidAfterTax.value))

const itemName = (hrid: string) => t(getItemDetailOf(hrid)?.name ?? hrid)

function parsePrice(value: string): number | null {
  return parsePriceInput(value)
}

function priceText(value: number): string {
  return formatPriceInput(value)
}

function materialInputKey(sourceHrid: string, materialHrid: string) {
  return `${sourceHrid}|${materialHrid}`
}

function materialInputValue(sourceHrid: string, materialHrid: string, fallback: number) {
  const key = materialInputKey(sourceHrid, materialHrid)
  return materialPriceInputs.value[key] ?? priceText(materialPriceOverrides.value[sourceHrid]?.[materialHrid] ?? fallback)
}

function onMaterialPriceInput(sourceHrid: string, materialHrid: string, value: string) {
  const key = materialInputKey(sourceHrid, materialHrid)
  materialPriceInputs.value[key] = value
}

function finishMaterialPriceInput(sourceHrid: string, materialHrid: string) {
  const key = materialInputKey(sourceHrid, materialHrid)
  if (!(key in materialPriceInputs.value)) return
  const value = materialPriceInputs.value[key]
  if (!value.trim()) {
    resetMaterialPrice(sourceHrid, materialHrid)
    return
  }
  const price = parsePrice(value)
  if (price === null) {
    ElMessage.warning(t("请输入有效的非负价格"))
  } else {
    materialPriceOverrides.value = {
      ...materialPriceOverrides.value,
      [sourceHrid]: { ...materialPriceOverrides.value[sourceHrid], [materialHrid]: price }
    }
  }
  delete materialPriceInputs.value[key]
}

function resetMaterialPrice(sourceHrid: string, materialHrid: string) {
  const next = { ...materialPriceOverrides.value }
  const prices = { ...next[sourceHrid] }
  delete prices[materialHrid]
  if (Object.keys(prices).length) next[sourceHrid] = prices
  else delete next[sourceHrid]
  materialPriceOverrides.value = next
  delete materialPriceInputs.value[materialInputKey(sourceHrid, materialHrid)]
}

function onSourcePriceInput(hrid: string, value: string) {
  sourcePriceInputs.value[hrid] = value
}

function finishSourcePriceInput(hrid: string) {
  if (!(hrid in sourcePriceInputs.value)) return
  const value = sourcePriceInputs.value[hrid]
  if (!value.trim()) {
    resetSourcePrice(hrid)
    return
  }
  const price = parsePrice(value)
  if (price === null) ElMessage.warning(t("请输入有效的非负价格"))
  else sourcePriceOverrides.value = { ...sourcePriceOverrides.value, [hrid]: price }
  delete sourcePriceInputs.value[hrid]
}

function resetSourcePrice(hrid: string) {
  const next = { ...sourcePriceOverrides.value }
  delete next[hrid]
  sourcePriceOverrides.value = next
  delete sourcePriceInputs.value[hrid]
}

function expectedCountText(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 4 })
}

function productPriceOf(hrid: string): number {
  const custom = fragmentProductPriceOverrides.value[hrid]
  return typeof custom === "number" && Number.isFinite(custom) && custom >= 0 ? custom : getPriceOf(hrid).bid
}

function resetStonePrice() {
  stonePriceOverride.value = null
  stonePriceInput.value = priceText(stonePrice.value)
}

function finishStonePriceInput() {
  if (!stonePriceInput.value.trim()) {
    resetStonePrice()
    return
  }
  const price = parsePrice(stonePriceInput.value)
  if (price === null) ElMessage.warning(t("请输入有效的非负价格"))
  else stonePriceOverride.value = price
  stonePriceInput.value = priceText(stonePrice.value)
}

function resetProductPrice(hrid: string) {
  const next = { ...fragmentProductPriceOverrides.value }
  delete next[hrid]
  fragmentProductPriceOverrides.value = next
  productPriceInputs.value[hrid] = priceText(getPriceOf(hrid).bid)
}

function onProductPriceInput(hrid: string, value: string) {
  const price = parsePrice(value)
  if (price === null) return
  // 手动调整产物时锁定当前贤者价格，行情刷新也不会改变本次换算的基准。
  if (stonePriceOverride.value === null && stonePrice.value >= 0) stonePriceOverride.value = stonePrice.value
  fragmentProductPriceOverrides.value = { ...fragmentProductPriceOverrides.value, [hrid]: price }
}

function finishProductPriceInput(hrid: string) {
  if (!productPriceInputs.value[hrid]?.trim()) {
    resetProductPrice(hrid)
    return
  }
  const price = parsePrice(productPriceInputs.value[hrid])
  if (price === null) ElMessage.warning(t("请输入有效的非负价格"))
  else onProductPriceInput(hrid, productPriceInputs.value[hrid])
  productPriceInputs.value[hrid] = priceText(productPriceOf(hrid))
}

/** 1 颗贤者石制作出的碎片数和每片纯材料成本；按当前工匠节省折算，不计卖出税。 */
const fragmentCraft = computed(() => {
  if (!stoneResult.value || stonePrice.value < 0) return null
  const recipe = getActionDetailOf("/actions/crafting/crushed_philosophers_stone")
  const outputCount = recipe?.outputItems.find(item => item.itemHrid === FRAGMENT_HRID)?.count ?? 0
  if (!recipe || outputCount <= 0) return null
  const artisanBuff = getBuffOf("crafting", "Artisan")
  let totalCost = 0
  if (recipe.upgradeItemHrid) {
    const price = recipe.upgradeItemHrid === STONE_HRID ? stonePrice.value : getPriceOf(recipe.upgradeItemHrid).ask
    if (price < 0) return null
    totalCost += price
  }
  for (const input of recipe.inputItems) {
    const price = input.itemHrid === STONE_HRID ? stonePrice.value : getPriceOf(input.itemHrid).ask
    if (price < 0) return null
    totalCost += input.count * (1 - artisanBuff) * price
  }
  const prosperityCoin = Math.min(totalCost, getProsperityCoinOf(recipe))
  return { outputCount, prosperityCoin, costPerFragment: (totalCost - prosperityCoin) / outputCount, artisanBuff }
})

interface FragmentProductPrice {
  hrid: string
  expectedCount: number
  marketPrice: number
  price: number
  custom: boolean
  remainingPrice: number | null
}

/** 固定贤者石投入，逐项反推其他产物报价不变时，该产物至少要卖多少才能回本。 */
const fragmentPricing = computed(() => {
  const craft = fragmentCraft.value
  if (!craft) return null
  const detail = getItemDetailOf(FRAGMENT_HRID)?.alchemyDetail
  if (!detail?.transmuteDropTable?.length) return null
  const ranks = catalystRank.value === -1 ? [0, 1, 2] : [catalystRank.value]
  const mainHrids = new Set(detail.transmuteDropTable.map(drop => drop.itemHrid))
  let best: {
    rank: number
    successRate: number
    actionCost: number
    extraIncome: number
    profit: number
    products: FragmentProductPrice[]
  } | null = null

  for (const rank of ranks) {
    const calc = new TransmuteCalculator({
      hrid: FRAGMENT_HRID,
      catalystRank: rank,
      includeRare: includeRare.value,
      ingredientPriceConfigList: [{ hrid: FRAGMENT_HRID, immutable: true, price: craft.costPerFragment }]
    })
    calc.setSellTaxFactor(NO_TAX_FACTOR)
    if (calc.ingredientListWithPrice.some(item => item.price < 0)) continue
    const products = detail.transmuteDropTable.map((drop) => {
      const marketPrice = getPriceOf(drop.itemHrid).bid
      const price = productPriceOf(drop.itemHrid)
      return {
        hrid: drop.itemHrid,
        expectedCount: detail.bulkMultiplier * calc.successRate * drop.dropRate * (drop.minCount + drop.maxCount) / 2,
        marketPrice,
        price,
        custom: Object.hasOwn(fragmentProductPriceOverrides.value, drop.itemHrid),
        remainingPrice: null
      } satisfies FragmentProductPrice
    })
    const extraIncome = calc.productListWithPrice
      .filter(item => !mainHrids.has(item.hrid))
      .reduce((sum, item) => sum + item.count * (item.rate ?? 1) * Math.max(0, getPriceOf(item.hrid).bid) * calc.successRate, 0)
    const mainIncome = products.reduce((sum, item) => sum + item.expectedCount * Math.max(0, item.price), 0)
    const candidate = {
      rank,
      successRate: calc.successRate,
      actionCost: calc.cost,
      extraIncome,
      profit: mainIncome + extraIncome - calc.cost,
      products
    }
    if (!best || candidate.profit > best.profit) best = candidate
  }
  if (!best) return null

  for (const product of best.products) {
    const others = best.products.filter(item => item.hrid !== product.hrid)
    if (product.expectedCount <= 0 || others.some(item => item.price < 0)) continue
    const otherIncome = others.reduce((sum, item) => sum + item.expectedCount * item.price, 0)
    product.remainingPrice = Math.max(0, (best.actionCost - best.extraIncome - otherIncome) / product.expectedCount)
  }
  return best
})

watch(stoneResult, () => {
  stonePriceInput.value = priceText(stonePrice.value)
  productPriceInputs.value = Object.fromEntries((fragmentPricing.value?.products ?? []).map(product => [product.hrid, priceText(product.price)]))
}, { immediate: true })

async function copyItemName(hrid: string) {
  try {
    await navigator.clipboard.writeText(itemName(hrid))
    ElMessage.success(t("已复制到剪贴板"))
  } catch {
    ElMessage.error(t("复制失败，请检查浏览器权限设置"))
  }
}

const materialPriceStatusOptions = computed<Array<{ value: MaterialPriceSelection, label: string, source: string }>>(() => [
  { value: PriceStatus.ASK, label: t("左"), source: t("市场价") },
  { value: PriceStatus.BID, label: t("右"), source: t("市场价") },
  { value: "CRAFT_ASK", label: t("左"), source: t("自制") },
  { value: "CRAFT_BID", label: t("右"), source: t("自制") }
])

function cancelCostHide() {
  if (costHideTimer) clearTimeout(costHideTimer)
  costHideTimer = undefined
}

function showCostPopover(hrid: string) {
  cancelCostHide()
  hoveredCostHrid.value = hrid
}

function scheduleCostHide(hrid: string) {
  cancelCostHide()
  costHideTimer = setTimeout(() => {
    if (hoveredCostHrid.value === hrid) hoveredCostHrid.value = null
  }, 180)
}

function togglePinnedCost(hrid: string) {
  cancelCostHide()
  pinnedCostHrid.value = pinnedCostHrid.value === hrid ? null : hrid
  hoveredCostHrid.value = hrid
}

function closeCostPopover(hrid: string) {
  if (pinnedCostHrid.value === hrid) pinnedCostHrid.value = null
  if (hoveredCostHrid.value === hrid) hoveredCostHrid.value = null
}

function isCostPopoverVisible(hrid: string) {
  return hoveredCostHrid.value === hrid || pinnedCostHrid.value === hrid
}

function toggleCostFormula(hrid: string) {
  if (formulaVisibleHrids.value.has(hrid)) formulaVisibleHrids.value.delete(hrid)
  else formulaVisibleHrids.value.add(hrid)
}

function actionLabel(action: string) {
  return action === "cheesesmithing" ? t("锻造") : action === "tailoring" ? t("裁缝") : t("制造")
}

function priceStatusLabel(status: MaterialPriceSelection) {
  if (status === "CRAFT_ASK") return `${t("自制")} · ${t("左")}`
  if (status === "CRAFT_BID") return `${t("自制")} · ${t("右")}`
  if (status === PriceStatus.BID) return t("右")
  return t("左")
}

function priceSourceLabel(source: string, status: MaterialPriceSelection) {
  if (source === "custom") return t("自定义价格")
  if (source === "shop") return t("商店固定价")
  if (status === "CRAFT_ASK" || status === "CRAFT_BID") return priceStatusLabel(status)
  if (source === "craft") return t("制造价回退")
  return `${t("市场价")} · ${priceStatusLabel(status)}`
}

function normalizeMaterialPriceStatus(status: MaterialPriceSelection): MaterialPriceSelection {
  return status === PriceStatus.BID || status === PriceStatus.BID_HIGH ? PriceStatus.BID : status === PriceStatus.ASK_LOW ? PriceStatus.ASK : status
}

function materialPriceStatusOf(sourceHrid: string, materialHrid: string): MaterialPriceSelection {
  return normalizeMaterialPriceStatus(materialPriceStatusOverrides.value[sourceHrid]?.[materialHrid] ?? gameStore.buyStatus)
}

function setMaterialPriceStatus(sourceHrid: string, materialHrid: string, status: MaterialPriceSelection) {
  if (!isMaterialPriceSelectionAvailable(materialHrid, status)) return
  const next = { ...materialPriceStatusOverrides.value }
  const sourceOverrides = { ...(next[sourceHrid] ?? {}) }
  if (sourceOverrides[materialHrid] === status) {
    delete sourceOverrides[materialHrid]
  } else {
    sourceOverrides[materialHrid] = status
  }
  if (Object.keys(sourceOverrides).length) next[sourceHrid] = sourceOverrides
  else delete next[sourceHrid]
  materialPriceStatusOverrides.value = next
}

function hasCustomMaterialPrice(sourceHrid: string) {
  return Object.hasOwn(sourcePriceOverrides.value, sourceHrid) || Object.keys(materialPriceOverrides.value[sourceHrid] ?? {}).length > 0
}

function hasSelectedPrice(row: StoneSourceRow) {
  if (hasCustomMaterialPrice(row.hrid)) return true

  const marketStatus = normalizeMaterialPriceStatus(gameStore.buyStatus)
  const globalStatus = craftMode.value
    ? marketStatus === PriceStatus.BID ? "CRAFT_BID" : "CRAFT_ASK"
    : marketStatus
  const overrides: Record<string, MaterialPriceSelection> = materialPriceStatusOverrides.value[row.hrid] ?? {}
  return Object.values(overrides).some(status => normalizeMaterialPriceStatus(status) !== globalStatus)
}

function hasMissingMaterialPrice(row: StoneSourceRow) {
  return row.craftBreakdown?.items.some(item => item.missingMarketPrice && !item.customPrice) ?? false
}

const hasEquipmentPriceOverrides = computed(() => [sourcePriceOverrides, materialPriceOverrides, materialPriceStatusOverrides, sourcePriceInputs, materialPriceInputs]
  .some(prices => Object.keys(prices.value).length > 0))

function hasEquipmentPriceOverridesFor(hrid: string) {
  return hasCustomMaterialPrice(hrid)
    || Object.keys(materialPriceStatusOverrides.value[hrid] ?? {}).length > 0
    || Object.hasOwn(sourcePriceInputs.value, hrid)
    || Object.keys(materialPriceInputs.value).some(key => key.startsWith(materialInputKey(hrid, "")))
}

function resetEquipmentPrices(hrid: string) {
  resetSourcePrice(hrid)
  delete materialPriceOverrides.value[hrid]
  delete materialPriceStatusOverrides.value[hrid]
  const prefix = materialInputKey(hrid, "")
  for (const key of Object.keys(materialPriceInputs.value)) {
    if (key.startsWith(prefix)) delete materialPriceInputs.value[key]
  }
}

function resetAllEquipmentPrices() {
  sourcePriceOverrides.value = {}
  materialPriceOverrides.value = {}
  materialPriceStatusOverrides.value = {}
  sourcePriceInputs.value = {}
  materialPriceInputs.value = {}
}

function materialCountText(row: StoneSourceRow, index: number) {
  const item = row.craftBreakdown?.items[index]
  if (!item) return "—"
  if (!item.artisanApplied || !row.craftBreakdown?.artisanBuff) return Format.number(item.count, 2)
  return `${Format.number(item.baseCount, 2)} × ${Format.percent(1 - row.craftBreakdown.artisanBuff)} = ${Format.number(item.count, 2)}`
}

const costPerStoneTooltip = t("单颗净成本：（买价 + 催化剂 − 副产物抵扣）÷ 平均每次出几颗，即搞到一颗石头实际花的钱。排行榜按它从便宜到贵排。")

function catalystHridOf(row: { method: string, catalystRankUsed: number }): string | null {
  if (row.catalystRankUsed === 2) return "/items/prime_catalyst"
  if (row.catalystRankUsed === 1) {
    return row.method === "transmute" ? "/items/catalyst_of_transmutation" : "/items/catalyst_of_decomposition"
  }
  return null
}

function compute() {
  // 游戏数据未就绪时跳过，等 marketData watcher 触发
  if (!getGameDataApi() || !gameStore.marketData) return
  try {
    // 清理旧版本中已保存但无法计算的自制价。
    let cleanedOverrides = materialPriceStatusOverrides.value
    for (const [source, materials] of Object.entries(materialPriceStatusOverrides.value as Record<string, Record<string, MaterialPriceSelection>>)) {
      for (const [material, status] of Object.entries(materials)) {
        if (isMaterialPriceSelectionAvailable(material, status)) continue
        if (cleanedOverrides === materialPriceStatusOverrides.value) cleanedOverrides = { ...cleanedOverrides }
        const sourceOverrides = { ...cleanedOverrides[source] }
        delete sourceOverrides[material]
        if (Object.keys(sourceOverrides).length) cleanedOverrides[source] = sourceOverrides
        else delete cleanedOverrides[source]
      }
    }
    if (cleanedOverrides !== materialPriceStatusOverrides.value) materialPriceStatusOverrides.value = cleanedOverrides
    stoneResult.value = runWithPlayerContext(playerStore.config, () => computeStoneLeaderboard({
      catalystRank: catalystRank.value,
      sellTaxFactor: includeTax.value ? SELL_TAX_FACTOR : NO_TAX_FACTOR,
      includeRare: includeRare.value,
      craftMode: craftMode.value,
      materialPriceStatusOverrides: cleanedOverrides,
      materialPriceOverrides: materialPriceOverrides.value,
      sourcePriceOverrides: sourcePriceOverrides.value
    }))
  } catch (e) {
    stoneResult.value = null
    console.error(e)
    ElMessage.error(t("计算失败，请打开控制台查看错误"))
  }
}

// 进页面即算；设置变化、市场数据刷新（约每小时/5 分钟轮询）、买卖价侧切换自动重算
watch([catalystRank, includeTax, includeRare, craftMode], compute, { immediate: true })
watch(() => gameStore.marketData?.timestamp, () => compute())
watch(() => [gameStore.buyStatus, gameStore.sellStatus], () => compute())
watch(() => playerStore.config.liveCommunityBuff && gameStore.communityBuffsLive, compute, { flush: "post" })
watch(() => playerStore.configVersion, compute, { flush: "post" })
watch(() => gameStore.gameData, compute, { flush: "post" })
watch([materialPriceStatusOverrides, materialPriceOverrides, sourcePriceOverrides], compute, { deep: true })
</script>

<template>
  <div class="app-container">
    <div class="game-info">
      <GameInfo />
      <div>
        <ActionConfig ref="actionConfig" :actions="['alchemy', 'crafting', 'enhancing', 'cheesesmithing', 'tailoring']" :equipments="['off_hand', 'hands', 'neck', 'earrings', 'ring', 'pouch', 'belt']" />
      </div>
    </div>

    <el-card>
      <template #header>
        <div class="flex items-center justify-between flex-wrap gap-2">
          <div class="flex items-center gap-2">
            <ItemIcon hrid="/items/philosophers_stone" :width="22" :height="22" />
            <span>{{ t('贤者路径计算') }}</span>
          </div>
          <el-button type="primary" plain @click="jewelryDialogVisible = true">
            {{ t('首饰') }}
          </el-button>
        </div>
      </template>
      <div class="flex flex-wrap items-center gap-3 mb-3">
        <el-button size="small" type="primary" plain @click="actionConfig?.openTalismans()">
          {{ t('腰带与符石') }}
        </el-button>
        <template v-if="belt">
          <ItemIcon :hrid="belt.hrid" :width="20" :height="20" />
          <span>{{ itemName(belt.hrid) }} +{{ belt.level }}</span>
          <span>{{ t('{0} 个槽', [belt.slots]) }}</span>
          <span>{{ t('符石威力 +{0}', [Format.percent(belt.power)]) }}</span>
          <el-tag v-if="belt.prosperity" type="success">
            {{ t('Prosperity') }} {{ Format.percent(belt.prosperity, 3) }}
          </el-tag>
          <el-tag v-if="belt.conservation" type="success">
            {{ t('Conservation') }} {{ Format.percent(belt.conservation, 3) }}
          </el-tag>
        </template>
        <span v-else>{{ t('未装备腰带') }}</span>
      </div>
      <div class="flex flex-wrap items-center gap-4">
        <PriceStatusSelect @change="handlePriceStatusChange" />
        <el-button size="small" :disabled="!hasEquipmentPriceOverrides" @click="resetAllEquipmentPrices">
          {{ t('重置全部装备自定义') }}
        </el-button>
        <div class="flex items-center flex-wrap gap-2">
          <span>{{ t('催化剂') }}</span>
          <el-radio-group v-model="catalystRank" size="small">
            <el-radio-button :label="-1">
              {{ t('自动') }}
            </el-radio-button>
            <el-radio-button :label="0">
              {{ t('无') }}
            </el-radio-button>
            <el-radio-button :label="1">
              {{ t('普通') }}
            </el-radio-button>
            <el-radio-button :label="2">
              {{ t('至高') }}
            </el-radio-button>
          </el-radio-group>
        </div>
        <el-checkbox v-model="includeTax" :label="t('计税')" />
        <el-checkbox v-model="includeRare" :label="t('稀有掉落')" />
        <el-checkbox v-model="craftMode" :label="t('买材料自制')" />
      </div>
      <div v-if="fragmentCraft" class="fragment-panel">
        <div class="fragment-panel-title">
          <ItemIcon :hrid="FRAGMENT_HRID" :width="22" :height="22" />
          <strong>{{ t('贤者碎片换算（未计税）') }}</strong>
        </div>
        <div class="fragment-cost-line">
          <span>{{ t('制作贤者碎片每片成本') }}</span>
          <strong>{{ Format.money(fragmentCraft.costPerFragment) }}</strong>
          <small>{{ t('每次制作 {0} 片，工匠节省 {1}', [fragmentCraft.outputCount, Format.percent(fragmentCraft.artisanBuff)]) }}</small>
          <small v-if="fragmentCraft.prosperityCoin">{{ t('Prosperity') }} −{{ Format.money(fragmentCraft.prosperityCoin) }}</small>
        </div>
        <template v-if="fragmentPricing">
          <div class="fragment-conversion-line">
            <span>{{ t('转化贤者碎片') }}</span>
            <span>{{ t('成功率') }} {{ Format.percent(fragmentPricing.successRate) }}</span>
            <span>{{ t('催化剂') }}：{{ fragmentPricing.rank === 0 ? t('无') : fragmentPricing.rank === 1 ? t('普通') : t('至高') }}</span>
            <span>{{ t('每片总投入') }} {{ Format.money(fragmentPricing.actionCost) }}</span>
          </div>
          <div class="fragment-product-scroll">
            <div class="fragment-product-grid fragment-product-heading">
              <span>{{ t('转化产物') }}</span>
              <span>{{ t('每片期望产出') }}</span>
              <span>{{ t('产物报价（未计税）') }}</span>
              <span>{{ t('该产物保本价') }}</span>
            </div>
            <div v-for="product in fragmentPricing.products" :key="product.hrid" class="fragment-product-grid fragment-product-row">
              <span class="fragment-product-name">
                <ItemIcon :hrid="product.hrid" :width="20" :height="20" />
                {{ itemName(product.hrid) }}
              </span>
              <span>{{ expectedCountText(product.expectedCount) }}</span>
              <span class="fragment-price-field">
                <el-input
                  v-model="productPriceInputs[product.hrid]"
                  size="small"
                  inputmode="decimal"
                  :aria-label="`${itemName(product.hrid)} ${t('产物报价（未计税）')}`"
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                  @blur="finishProductPriceInput(product.hrid)"
                />
                <small>{{ t('市场价') }} {{ Format.price(product.marketPrice) }}</small>
                <el-button v-if="product.custom" link size="small" @click="resetProductPrice(product.hrid)">
                  {{ t('重置') }}
                </el-button>
              </span>
              <strong>{{ product.remainingPrice === null ? '—' : Format.money(product.remainingPrice) }}</strong>
            </div>
          </div>
          <div class="fragment-note">
            {{ t('保本价按其他产物当前报价反推；修改任一报价会同步更新其他产物保本价，贤者价格保持不变。') }}
            <template v-if="includeRare && fragmentPricing.extraIncome > 0">
              {{ t('稀有及精华期望抵扣') }} {{ Format.money(fragmentPricing.extraIncome) }}。
            </template>
          </div>
        </template>
      </div>
    </el-card>

    <el-card v-if="stoneResult" class="mt-4">
      <template #header>
        <div class="flex items-center justify-between flex-wrap gap-2">
          <span>{{ t('{0} 种来源参与排行（无卖单的按制造成本计入，{1} 种无法定价未计入）', [stoneResult.rows.length - stoneResult.excludedCount, stoneResult.excludedCount]) }}</span>
          <div class="stone-price-editor">
            <span>{{ t('贤者之石价格') }}：</span>
            <el-input
              v-model="stonePriceInput"
              size="small"
              inputmode="decimal"
              :aria-label="t('贤者之石价格')"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              @blur="finishStonePriceInput"
            />
            <el-button v-if="stonePriceOverride !== null" link size="small" @click="resetStonePrice">
              {{ t('跟随市场') }}
            </el-button>
            <span v-if="stonePriceOverride !== null" class="stone-price-market">{{ t('市场价') }} {{ Format.price(stoneResult.stoneBid) }}</span>
            <span v-if="includeTax && stoneBidAfterTax >= 0">（{{ t('税后') }}：{{ Format.price(stoneBidAfterTax) }}）</span>
          </div>
        </div>
      </template>
      <el-table :data="rankedRows" size="small" max-height="560">
        <el-table-column :label="t('来源物品')" min-width="170">
          <template #default="{ row }">
            <el-popover
              :visible="isCostPopoverVisible(row.hrid)"
              placement="bottom-start"
              :fallback-placements="['top-start']"
              :width="860"
              :persistent="true"
            >
              <template #reference>
                <div class="flex items-center gap-1">
                  <span
                    class="cost-name-trigger flex items-center gap-1"
                    role="button"
                    tabindex="0"
                    :title="pinnedCostHrid === row.hrid ? t('点击取消固定') : t('悬停查看，点击固定')"
                    @mouseenter="showCostPopover(row.hrid)"
                    @mouseleave="scheduleCostHide(row.hrid)"
                    @click.stop="togglePinnedCost(row.hrid)"
                    @keydown.enter.prevent="togglePinnedCost(row.hrid)"
                  >
                    <ItemIcon v-if="catalystHridOf(row)" :hrid="catalystHridOf(row)!" :width="22" :height="22" />
                    <ItemIcon :hrid="row.hrid" :width="20" :height="20" />
                    <span :class="{ 'custom-price-name': hasSelectedPrice(row) }">{{ itemName(row.hrid) }}</span>
                    <span v-if="row.buyPrice < 0" class="missing-price-marker">[{{ t('缺') }}]</span>
                    <span v-else-if="hasCustomMaterialPrice(row.hrid)" class="custom-price-marker">[{{ t('自') }}]</span>
                    <span v-else-if="row.marketAsk < 0 || hasMissingMaterialPrice(row)" class="missing-price-marker">[{{ t('缺') }}]</span>
                  </span>
                  <el-button
                    link
                    size="small"
                    :icon="CopyDocument"
                    :title="t('复制物品名字')"
                    :aria-label="`${t('复制物品名字')}：${itemName(row.hrid)}`"
                    @click.stop="copyItemName(row.hrid)"
                  />
                </div>
              </template>
              <div
                class="cost-popover"
                @mouseenter="showCostPopover(row.hrid)"
                @mouseleave="scheduleCostHide(row.hrid)"
              >
                <div class="cost-popover-header">
                  <div class="flex items-center gap-1 font-bold">
                    <ItemIcon :hrid="row.hrid" :width="22" :height="22" />
                    {{ itemName(row.hrid) }} · {{ t('单步制作成本') }}
                  </div>
                  <el-button
                    v-if="pinnedCostHrid === row.hrid"
                    class="cost-popover-close"
                    link
                    circle
                    size="small"
                    :title="t('关闭')"
                    :aria-label="t('关闭')"
                    @click="closeCostPopover(row.hrid)"
                  >
                    <el-icon><Close /></el-icon>
                  </el-button>
                </div>
                <div class="source-price-editor flex items-center gap-2 mb-2">
                  <span>{{ t('自定义价格') }}：</span>
                  <el-input
                    :model-value="sourcePriceInputs[row.hrid] ?? priceText(sourcePriceOverrides[row.hrid] ?? row.buyPrice)"
                    size="small"
                    inputmode="decimal"
                    :aria-label="`${itemName(row.hrid)} ${t('自定义价格')}`"
                    @input="onSourcePriceInput(row.hrid, $event)"
                    @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                    @blur="finishSourcePriceInput(row.hrid)"
                  />
                  <el-button v-if="row.customBuyPrice" link size="small" @click="resetSourcePrice(row.hrid)">
                    {{ t('重置') }}
                  </el-button>
                  <el-button link size="small" :disabled="!hasEquipmentPriceOverridesFor(row.hrid)" @click="resetEquipmentPrices(row.hrid)">
                    {{ t('重置此装备自定义') }}
                  </el-button>
                </div>
                <template v-if="row.craftBreakdown">
                  <div class="font-size-12px color-gray-500 mb-2">
                    {{ t('途径') }}：{{ actionLabel(row.craftBreakdown.action) }} ·
                    {{ t('工匠节省') }}：{{ Format.percent(row.craftBreakdown.artisanBuff) }}
                  </div>
                  <div class="cost-grid cost-grid-header">
                    <span>{{ t('材料') }}</span>
                    <span>{{ t('折算数量') }}</span>
                    <span>{{ t('小计') }}</span>
                    <span>{{ t('收购价') }}</span>
                    <span>{{ t('自制价') }}</span>
                    <span>{{ t('自定义') }}</span>
                  </div>
                  <div v-for="(item, index) in row.craftBreakdown.items" :key="`${item.hrid}-${index}`" class="cost-grid cost-grid-row">
                    <span class="flex items-center gap-1 min-w-0">
                      <ItemIcon :hrid="item.hrid" :width="18" :height="18" />
                      <span class="truncate">{{ itemName(item.hrid) }}</span>
                      <span v-if="item.customPrice" class="custom-price-marker">[{{ t('自') }}]</span>
                      <span v-else-if="item.missingMarketPrice" class="missing-price-marker">[{{ t('缺') }}]</span>
                      <el-button
                        link
                        size="small"
                        :icon="CopyDocument"
                        :title="t('复制物品名字')"
                        :aria-label="`${t('复制物品名字')}：${itemName(item.hrid)}`"
                        @click.stop="copyItemName(item.hrid)"
                      />
                    </span>
                    <span>{{ materialCountText(row, index) }}</span>
                    <span>{{ item.unitPrice < 0 ? '—' : Format.money(item.subtotal) }}</span>
                    <span v-for="(options, group) in [materialPriceStatusOptions.slice(0, 2), materialPriceStatusOptions.slice(2)]" :key="group" class="price-status-buttons">
                      <template v-for="option in options" :key="option.value">
                        <el-button
                          size="small"
                          :title="`${option.source} · ${option.label}`"
                          :aria-label="`${option.source} · ${option.label}`"
                          :type="materialPriceStatusOf(row.hrid, item.hrid) === option.value ? 'success' : ''"
                          :disabled="!isMaterialPriceSelectionAvailable(item.hrid, option.value)"
                          @click="setMaterialPriceStatus(row.hrid, item.hrid, option.value)"
                        >
                          {{ option.label }}
                        </el-button>
                      </template>
                    </span>
                    <span class="material-price-editor">
                      <el-input
                        :model-value="materialInputValue(row.hrid, item.hrid, item.unitPrice)"
                        size="small"
                        inputmode="decimal"
                        :aria-label="`${itemName(item.hrid)} ${t('自定义价格')}`"
                        @input="onMaterialPriceInput(row.hrid, item.hrid, $event)"
                        @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                        @blur="finishMaterialPriceInput(row.hrid, item.hrid)"
                      />
                      <small class="block color-gray-400">{{ priceSourceLabel(item.priceSource, item.priceStatus) }}</small>
                      <el-button v-if="item.customPrice" link size="small" @click="resetMaterialPrice(row.hrid, item.hrid)">{{ t('重置') }}</el-button>
                    </span>
                  </div>
                </template>
                <el-empty v-else :description="t('该物品没有可计算的单步制造配方。')" :image-size="44" />
                <div class="cost-popover-footer" :class="{ 'has-formula': formulaVisibleHrids.has(row.hrid) }">
                  <div class="cost-summary">
                    <div v-if="row.craftBreakdown" class="font-bold">
                      <span v-if="row.craftBreakdown.teaCost">{{ t('制作茶费') }} +{{ Format.money(row.craftBreakdown.teaCost) }} · </span>
                      <span v-if="row.craftBreakdown.prosperityCoin">{{ t('招财抵扣茶费') }} −{{ Format.money(row.craftBreakdown.prosperityCoin) }} · </span>
                      {{ t('合计') }} {{ row.craftBreakdown.total < 0 ? '—' : Format.money(row.craftBreakdown.total) }}
                    </div>
                    <el-button size="small" :aria-expanded="formulaVisibleHrids.has(row.hrid)" @click="toggleCostFormula(row.hrid)">
                      {{ t(formulaVisibleHrids.has(row.hrid) ? '隐藏公式' : '显示公式') }}
                    </el-button>
                  </div>
                  <StoneCostFormula v-if="formulaVisibleHrids.has(row.hrid)" :row="row" :stone-proceeds="stoneBidAfterTax" />
                </div>
              </div>
            </el-popover>
          </template>
        </el-table-column>
        <el-table-column :label="t('装备买价')" align="right" width="150">
          <template #default="{ row }">
            <span class="flex items-center justify-end gap-1">
              <el-tag v-if="row.customBuyPrice" size="small" type="success">{{ t('自') }}</el-tag>
              <el-tag v-else-if="row.useCraft" size="small" type="info">
                {{ t('自制') }}
              </el-tag>
              {{ Format.price(row.buyPrice) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('装备标准价')" align="right" width="150">
          <template #default="{ row }">
            <span :title="t('装备标准价：贤者税后期望收入加副产物抵扣，减去催化剂等额外成本。')">
              {{ stoneEquipmentStandardPrice(row, stoneBidAfterTax) === null ? '—' : Format.money(stoneEquipmentStandardPrice(row, stoneBidAfterTax)!) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column align="right" width="200">
          <template #header>
            <el-tooltip placement="top" effect="light">
              <template #content>
                <div style="max-width: 320px">
                  {{ costPerStoneTooltip }}
                </div>
              </template>
              <div style="display: flex; justify-content: flex-end; align-items: center; gap: 5px">
                <div>{{ t('贤者成本（单颗净成本）') }}</div>
                <el-icon><Warning /></el-icon>
              </div>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <span class="font-bold">{{ row.stonesPerAction === 0 ? '—' : Format.price(row.costPerStone) }}</span>
          </template>
        </el-table-column>
        <el-table-column align="right" min-width="120">
          <template #header>
            <el-tooltip placement="top" effect="light" :content="t('直接买入单价 − 单颗净成本')">
              <span>{{ t('自制节省') }} <el-icon><Warning /></el-icon></span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <span :class="stoneResult.stoneAsk >= row.costPerStone ? 'color-green' : 'color-red'">
              {{ stoneResult.stoneAsk >= 0 && row.stonesPerAction > 0 ? Format.money(stoneResult.stoneAsk - row.costPerStone) : "—" }}
            </span>
          </template>
        </el-table-column>
        <el-table-column align="right" min-width="120">
          <template #header>
            <el-tooltip placement="top" effect="light">
              <template #content>
                <div style="max-width: 320px">
                  {{ t('贤者之石设置价扣除所选税费后 − 单颗净成本') }}
                </div>
              </template>
              <div style="display: flex; justify-content: flex-end; align-items: center; gap: 5px">
                <div>{{ t('卖出盈亏') }}</div>
                <el-icon><Warning /></el-icon>
              </div>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <!-- 价差可为负，不能用 Format.price——负数会被当"无单"哨兵 -->
            <span :class="(stoneBidAfterTax - row.costPerStone) >= 0 ? 'color-green' : 'color-red'">
              {{ stoneBidAfterTax >= 0 && row.stonesPerAction > 0 ? Format.money(stoneBidAfterTax - row.costPerStone) : "—" }}
            </span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
    <JewelryWageDialog v-model="jewelryDialogVisible" />
  </div>
</template>

<style scoped>
.cost-popover {
  position: relative;
  width: 100%;
  max-height: calc(100vh - 40px);
  overflow-y: auto;
  box-sizing: border-box;
}

.cost-popover-header {
  position: relative;
  min-height: 24px;
  padding-right: 28px;
  margin-bottom: 8px;
}

.cost-popover-close {
  position: absolute;
  top: -4px;
  right: -4px;
}

.cost-popover-footer {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
  margin-top: 10px;
}

.cost-popover-footer.has-formula {
  grid-template-columns: minmax(150px, 1fr) minmax(0, 2fr);
  align-items: start;
}

.cost-summary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

@media (max-width: 600px) {
  .cost-popover-footer.has-formula {
    grid-template-columns: 1fr;
  }
}

.stone-price-editor,
.fragment-panel-title,
.fragment-cost-line,
.fragment-conversion-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.stone-price-editor {
  font-size: 13px;
}

.stone-price-editor :deep(.el-input) {
  width: 140px;
}

.stone-price-market,
.fragment-cost-line small,
.fragment-price-field small,
.fragment-note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.fragment-panel {
  padding: 12px;
  margin-top: 14px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
}

.fragment-panel-title {
  margin-bottom: 10px;
}

.fragment-cost-line {
  margin-bottom: 10px;
}

.fragment-conversion-line {
  padding: 8px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}

.fragment-product-scroll {
  overflow-x: auto;
}

.fragment-product-grid {
  display: grid;
  grid-template-columns: minmax(180px, 1.25fr) 110px minmax(210px, 1fr) 130px;
  align-items: center;
  gap: 10px;
  min-width: 690px;
  padding: 7px 4px;
}

.fragment-product-heading {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  border-bottom: 1px solid var(--el-border-color-light);
}

.fragment-product-row {
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.fragment-product-name,
.fragment-price-field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.fragment-price-field :deep(.el-input) {
  width: 112px;
  flex-shrink: 0;
}

.fragment-note {
  margin-top: 8px;
  line-height: 1.5;
}

.cost-name-trigger {
  width: fit-content;
  cursor: pointer;
  border-bottom: 1px dashed var(--el-color-primary-light-3);
}

.custom-price-name,
.custom-price-marker {
  color: var(--el-color-success);
}

.custom-price-marker {
  font-weight: 700;
}

.missing-price-marker {
  color: var(--el-color-danger);
  font-weight: 700;
}

.material-price-editor :deep(.el-input) {
  width: 100%;
}

.source-price-editor :deep(.el-input) {
  width: 180px;
}

.cost-grid {
  display: grid;
  grid-template-columns: minmax(150px, 1.4fr) minmax(145px, 1.2fr) 80px 90px 90px minmax(120px, 1fr);
  column-gap: 10px;
  align-items: center;
}

.cost-grid-header {
  padding: 6px 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  border-bottom: 1px solid var(--el-border-color-light);
}

.cost-grid-row {
  min-height: 42px;
  padding: 4px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  font-size: 13px;
}

.price-status-buttons {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 3px;
}

.price-status-buttons :deep(.el-button) {
  min-width: 38px;
  padding-inline: 7px;
  margin-left: 0;
}

.price-status-separator {
  color: var(--el-text-color-placeholder);
  margin-inline: 3px;
}
</style>
