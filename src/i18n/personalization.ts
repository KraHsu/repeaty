export const personalizationMessages = {
  '或按 {keys}': 'Or press {keys}',
  全部: 'All',
  阅读: 'Reading',
  复制: 'Copy',
  '在设置中调整快捷键、菜单、阅读字体和配色。选区查询可在插件页面安装。':
    'Customize shortcuts, menus, reading fonts and colors in Settings. Install Selection lookup from Plugins.',
  打开设置: 'Open settings',
  菜单与工具栏: 'Menus and toolbars',
  操作: 'Controls',
  阅读工具栏: 'Reading toolbar',
  选区工具栏: 'Selection toolbar',
  阅读右键菜单: 'Reading context menu',
  复习菜单: 'Review menu',
  配置位置: 'Surface',
  '按使用习惯调整阅读操作。停用插件后，其操作自动移除；重新启用会恢复原有排序。':
    'Arrange reading actions to suit your workflow. Disabled plugins disappear from the menu and regain their position when enabled.',
  显示选区工具栏: 'Show selection toolbar',
  选区工具栏不透明度: 'Selection toolbar opacity',
  '上移 {name}': 'Move {name} up',
  '下移 {name}': 'Move {name} down',
  '菜单设置未保存，请重试。': 'Menu settings were not saved. Please retry.',
  复制选中文字: 'Copy selected text',
  切换阅读预览: 'Toggle reading preview',
  '无法复制，请使用系统的复制操作。': 'Could not copy. Use the system copy action.',
  语言与翻译: 'Language and translations',
  语言: 'Language',
  '未翻译的条目使用英文。可导出语言包补充译文，再导入到当前学习库；不会翻译或修改学习内容。':
    'Untranslated text falls back to English. Export a language pack to add translations, then import it into this library. Study content is never translated or changed.',
  导入语言包: 'Import language pack',
  导出语言包: 'Export language pack',
  移除自定义翻译: 'Remove custom translations',
  '即将导入 {language} 的 {count} 条译文。': 'Import {count} translations for {language}.',
  应用译文: 'Apply translations',
  '语言包过大。': 'The language pack is too large.',
  '语言包格式无效。': 'Invalid language pack format.',
  '语言包包含未知的消息。': 'The language pack contains unknown messages.',
  '译文为空或占位符不匹配。': 'A translation is empty or has mismatched placeholders.',
  '语言包未保存，请重试。': 'The language pack was not saved. Please retry.',
  显示语言: 'Display language',
  '选择软件界面使用的语言。跟随系统时随设备语言自动切换。':
    'Choose the language of the app interface. Follow system switches along with the device language.',
  检索索引: 'Search index',
  重建: 'Rebuild',
  '材料全文搜索在本机按需建立索引，重建不会修改材料内容。':
    'Full-text material search builds its index on this device when needed. Rebuilding never changes your materials.',
  '搜索结果缺失或过期时使用。下次搜索材料时会重新读取全部材料。':
    'Use this when results are missing or outdated. All materials are reread on your next search.',
  '检索索引已清除，下次搜索材料时将重新读取全部材料。':
    'Search index cleared. All materials will be reread on your next search.',
  仅桌面版: 'Desktop only',
  学习助手: 'Study assistant',
  '围绕授权材料学习问答、梳理知识关系、制卡与简单纠错，检查建议后应用。':
    'Ask about permitted materials, map related ideas, draft cards and fix simple mistakes. Review suggestions before applying them.',
  'EPUB 与 HTML 阅读': 'EPUB and HTML reader',
  '离线阅读 EPUB 章节与 HTML 材料，保留原件、图片、目录和精确出处。':
    'Read EPUB chapters and HTML materials offline, keeping originals, images, contents and exact sources.',
  格式清理: 'Format cleanup',
  '预览 Markdown 空白、缩进和自定义替换，保护代码与链接，再保存为可撤销的新版本。':
    'Preview Markdown whitespace, indentation and custom replacements while protecting code and links, then save an undoable new version.',
  '个人 FSRS 参数': 'Personal FSRS parameters',
  '在本机训练并验证个人复习参数，明确采用或回退，保留既有学习记录。':
    'Train and validate personal review parameters on this device, then adopt or roll back explicitly. Existing records are kept.',
  '读取 LeetCode 题目，在本机保留练习与提交记录。':
    'Read LeetCode questions and keep local practice and submission history.',
  'Obsidian 来源': 'Obsidian source',
  '只读连接 Obsidian 笔记库，保留笔记链接与本地附件，确认后采用来源更新。':
    'Connect an Obsidian vault read-only, keeping note links and local attachments. Source updates apply after you confirm them.',
  'PDF 阅读器': 'PDF reader',
  '离线阅读 PDF，搜索、缩放、旋转并从精确选区制卡。':
    'Read PDFs offline. Search, zoom, rotate and create cards from exact selections.',
  'Readwise 来源': 'Readwise source',
  '从 Reader API、高亮 API 或本地导出目录收集正文和高亮；更新先进入待确认列表。':
    'Collect documents and highlights from the Reader API, Highlights API or a local export. Updates wait for your confirmation.',
  '复习时显示最近保存的评分记录，不改变复习安排。':
    'Display recent saved review ratings without changing scheduling.',
  学习统计: 'Study statistics',
  '按学习日查看阅读、正式评分、纯练习与前台使用时间，区分实际记录和当前计划。':
    'See reading, formal ratings, practice and foreground time by study day, separating actual records from current plans.',
  输入作答: 'Typed answer',
  '先输入答案再显示答案，比较时不区分大小写。':
    'Type an answer before revealing it, with case-insensitive comparison.',
  图像与公式遮挡: 'Image and formula occlusion',
  '图片区域摘录、批注与独立遮挡复习；在渲染公式上选择需要回忆的部分。':
    'Excerpt and annotate image regions for separate occlusion review, and choose parts of rendered formulas to recall.',
  选区查询: 'Selection lookup',
  '把选中的文字带到可编辑的搜索、词典或问答网站；打开前核对目标与内容。':
    'Send selected text to an editable search, dictionary or Q&A site. Check the target and content before opening.',
} as const
