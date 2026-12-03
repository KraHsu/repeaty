/** Shared by every edition; Nuxt UI owns control, focus and interaction styling. */
export const ui = {
  colors: { primary: 'sage', neutral: 'stone' },
  button: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] rounded-[var(--radius-sm)] text-sm cursor-pointer',
    },
  },
  input: {
    slots: { root: 'w-full', base: 'min-h-[var(--ui-control-height)] rounded-[var(--radius-sm)]' },
    variants: { size: { md: { base: 'text-sm' } } },
  },
  formField: {
    slots: {
      label: 'text-sm font-medium',
      description: 'text-xs',
      help: 'text-xs',
      error: 'text-xs',
    },
  },
  alert: { slots: { root: 'rounded-[8px] px-3.5 py-2.5', description: 'text-xs' } },
  card: { slots: { root: 'rounded-[var(--radius-md)]' } },
  badge: { slots: { base: 'rounded-[var(--radius-xs)]' } },
  checkbox: { slots: { base: 'rounded-[var(--radius-xs)]' } },
  switch: {
    defaultVariants: { size: 'sm' },
    slots: { thumb: 'shadow-xs' },
  },
  tabs: {
    slots: {
      list: 'rounded-[8px] p-[3px]',
      trigger: 'rounded-[var(--radius-sm)]',
      indicator: 'rounded-[var(--radius-sm)]',
    },
    variants: {
      variant: {
        pill: {
          list: 'rounded-[8px]',
          trigger: 'before:rounded-[var(--radius-sm)]',
          indicator: 'rounded-[var(--radius-sm)]',
        },
      },
    },
  },
  textarea: {
    slots: { root: 'w-full', base: 'rounded-[var(--radius-sm)] leading-relaxed' },
    variants: { size: { md: { base: 'text-sm' } } },
  },
  select: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] w-full rounded-[var(--radius-sm)] cursor-pointer',
      content: 'z-[1200] rounded-[var(--radius-md)]',
      item: 'before:rounded-[var(--radius-xs)]',
    },
    variants: { size: { md: { base: 'text-sm', item: 'text-sm' } } },
  },
  selectMenu: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] w-full rounded-[var(--radius-sm)]',
      content: 'z-[1200] rounded-[var(--radius-md)]',
      item: 'before:rounded-[var(--radius-xs)]',
    },
    variants: { size: { md: { base: 'text-sm', item: 'text-sm' } } },
  },
  dropdownMenu: {
    slots: {
      content: 'z-[1200] rounded-[var(--radius-md)]',
      item: 'before:rounded-[var(--radius-sm)]',
    },
  },
  tooltip: { slots: { content: 'z-[1300] rounded-[var(--radius-sm)]' } },
  popover: { slots: { content: 'z-[1200] rounded-[var(--radius-md)]' } },
} as const
