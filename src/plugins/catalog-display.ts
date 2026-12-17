import { t } from '../i18n'

/**
 * Host-side display text for the official catalog. Plugin source never enters the host build:
 * this only maps catalog ids to localized names and one-line descriptions so the directory
 * does not show raw English manifest text in a Chinese interface (or the reverse).
 */
const officialText: Readonly<Record<string, { name: () => string; description: () => string }>> = {
  assistant: {
    name: () => t('学习助手'),
    description: () => t('围绕授权材料学习问答、梳理知识关系、制卡与简单纠错，检查建议后应用。'),
  },
  'document-reader': {
    name: () => t('EPUB 与 HTML 阅读'),
    description: () => t('离线阅读 EPUB 章节与 HTML 材料，保留原件、图片、目录和精确出处。'),
  },
  'format-cleanup': {
    name: () => t('格式清理'),
    description: () =>
      t('预览 Markdown 空白、缩进和自定义替换，保护代码与链接，再保存为可撤销的新版本。'),
  },
  'fsrs-optimizer': {
    name: () => t('个人 FSRS 参数'),
    description: () => t('在本机训练并验证个人复习参数，明确采用或回退，保留既有学习记录。'),
  },
  leetcode: {
    name: () => 'LeetCode',
    description: () => t('读取 LeetCode 题目，在本机保留练习与提交记录。'),
  },
  obsidian: {
    name: () => t('Obsidian 来源'),
    description: () => t('只读连接 Obsidian 笔记库，保留笔记链接与本地附件，确认后采用来源更新。'),
  },
  'pdf-reader': {
    name: () => t('PDF 阅读器'),
    description: () => t('离线阅读 PDF，搜索、缩放、旋转并从精确选区制卡。'),
  },
  readwise: {
    name: () => t('Readwise 来源'),
    description: () =>
      t('从 Reader API、高亮 API 或本地导出目录收集正文和高亮；更新先进入待确认列表。'),
  },
  'review-heatmap': {
    name: () => t('复习热力图'),
    description: () => t('在学习概览中以日历热力图展示最近 365 天的正式评分次数。'),
  },
  'review-history': {
    name: () => t('答题历史'),
    description: () => t('复习时显示最近保存的评分记录，不改变复习安排。'),
  },
  'study-statistics': {
    name: () => t('学习统计'),
    description: () =>
      t('按学习日查看阅读、正式评分、纯练习与前台使用时间，区分实际记录和当前计划。'),
  },
  'typed-answer': {
    name: () => t('输入作答'),
    description: () => t('先输入答案再显示答案，比较时不区分大小写。'),
  },
  'visual-occlusion': {
    name: () => t('图像与公式遮挡'),
    description: () => t('图片区域摘录、批注与独立遮挡复习；在渲染公式上选择需要回忆的部分。'),
  },
  'web-lookup': {
    name: () => t('选区查询'),
    description: () => t('把选中的文字带到可编辑的搜索、词典或问答网站；打开前核对目标与内容。'),
  },
}

export interface PluginDisplaySource {
  id: string
  /** Only catalog entries or packages authored by Repeaty use the host's localized text. */
  official: boolean
  label?: string
  name?: string
  description?: string
  kind?: 'frontend' | 'local'
}

export interface PluginDisplay {
  name: string
  description: string
}

export function pluginDisplay(source: PluginDisplaySource): PluginDisplay {
  const localized = source.official ? officialText[source.id] : undefined
  if (localized) return { name: localized.name(), description: localized.description() }
  return {
    name: t(source.label ?? source.name ?? source.id),
    description: t(source.description ?? (source.kind === 'local' ? '桌面应用' : '桌面与网页')),
  }
}

export const PLUGIN_AVATAR_TONES = [
  'green',
  'blue',
  'indigo',
  'orange',
  'rose',
  'teal',
  'purple',
  'slate',
  'gold',
  'magenta',
] as const
export type PluginAvatarTone = (typeof PLUGIN_AVATAR_TONES)[number]

/** FNV-1a: stable across sessions, locales and platforms, so a plugin keeps its color. */
function hash(value: string) {
  let result = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 0x01000193) >>> 0
  }
  return result
}

/** Deterministic letter avatar; the tone follows the id so renaming or translation keeps it. */
export function pluginAvatar(id: string, name: string): { letter: string; tone: PluginAvatarTone } {
  const letter = Array.from(name.trim()).find((char) => /[\p{L}\p{N}]/u.test(char)) ?? '?'
  return {
    letter: letter.toLocaleUpperCase(),
    tone: PLUGIN_AVATAR_TONES[hash(id) % PLUGIN_AVATAR_TONES.length]!,
  }
}
