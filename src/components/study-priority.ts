import { t } from '../i18n'

/** Shared option list for study-priority selects (settings rows and sheet rows). */
export function studyPriorityOptions(inheritedValue: number) {
  return [
    { value: 'inherit', label: `${t('继承上级')} · ${inheritedValue}` },
    { value: '0', label: t('0 · 绝对优先') },
    ...Array.from({ length: 9 }, (_, index) => ({
      value: String(index + 1),
      label:
        index === 0
          ? t('1 · 最高常规优先级')
          : index === 8
            ? t('9 · 最低常规优先级')
            : String(index + 1),
    })),
  ]
}

export function studyPriorityDescription(inheritedFrom?: string) {
  return [
    inheritedFrom ? t('继承来源：{p0}。', { p0: inheritedFrom }) : '',
    t('0 为绝对优先，1–9 从高到低；选择继承时随上级设置变化。优先级不修改到期日期。'),
  ]
    .filter(Boolean)
    .join(' ')
}

export function studyPrioritySelectValue(value: number | undefined) {
  return value === undefined ? 'inherit' : String(value)
}

export function parseStudyPriority(value: unknown) {
  return value === 'inherit' ? undefined : Number(value)
}
