// macOS sheet system: AppModal guard, grouped inset deck sheet and editor chrome.
export const macosSheetMessages = {
  '放弃未保存的修改？': 'Discard unsaved changes?',
  '关闭后，本次修改将不会保存。': 'If you close now, your changes will not be saved.',
  放弃修改: 'Discard Changes',
  颜色: 'Color',
  '卡组内容或用途（可选）': 'What this deck covers (optional)',
  学习规则: 'Study rules',
  每日上限: 'Daily limits',
  '按本机日期重置；设为 0 则不安排。学习和重学步骤不受限。':
    'Resets on this device’s date; 0 schedules none. Learning and relearning steps are not limited.',
  复习行为: 'Review behavior',
  目标记忆保留率: 'Desired retention',
  同笔记其他卡片暂缓至明天: 'Bury sibling cards until tomorrow',
  '复习时遗忘达到指定次数，会标记为顽固卡；设为 0 关闭。':
    'Cards that lapse this many times are marked as leeches; 0 turns this off.',
  '保留率越高复习越频繁，修改仅影响之后的评分。':
    'Higher retention means more frequent reviews. Changes apply to future ratings only.',
  '删除卡组「{name}」？': 'Delete deck “{name}”?',
  '删除卡组…': 'Delete Deck…',
} as const
