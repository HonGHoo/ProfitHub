import { readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { getTrans } from "@/locales"
import lang from "@/locales/lang"

it("精炼装备的新旧名称都能在中文界面显示", () => {
  const data = JSON.parse(readFileSync("public/data/data.json", "utf8"))
  const refined = Object.entries<{ name: string }>(data.itemDetailMap).filter(([id]) => id.endsWith("_refined"))
  expect(refined.length).toBeGreaterThan(0)
  for (const [, item] of refined) {
    for (const locale of [lang.zhCn, lang.zhTw] as Record<string, string>[]) {
      expect(locale[item.name], item.name).toMatch(/\p{Script=Han}.*★$/u)
    }
  }
  expect(getTrans("Pathbreaker Boots ★")).toBe("开路者靴 ★")
  expect(getTrans("Pathbreaker Boots (R)")).toBe("开路者靴（精）")
})
