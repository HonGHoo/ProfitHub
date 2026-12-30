import en from "./en"
import zhCn from "./zh-cn"
import zhTw from "./zh-tw"

// 新数据以 ★ 标记精炼装备，旧预设和旧版数据仍使用 (R)。
// 在注册词典前补齐别名，让模板 t() 和计算器 getTrans() 共用同一译名。
for (const messages of [zhCn, zhTw] as Record<string, string>[]) {
  for (const [key, value] of Object.entries(messages)) {
    if (key.endsWith(" (R)")) {
      messages[key.slice(0, -4) + " ★"] ??= value.replace(/（精）$/, " ★")
    }
  }
}

export default {
  en,
  zhCn,
  zhTw
}
