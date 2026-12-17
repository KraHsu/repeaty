import type { NuxtUIOptions } from '@nuxt/ui/vite'

/** Shared by every edition; Nuxt UI owns control, focus and interaction styling. */
export const ui = {
  colors: { primary: 'sage', neutral: 'zinc' },
  button: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] rounded-[var(--radius-sm)] text-sm cursor-pointer transition-colors duration-200 ease-out',
    },
  },
  input: {
    slots: {
      root: 'w-full',
      base: 'min-h-[var(--ui-control-height)] rounded-[var(--radius-sm)] placeholder:text-muted transition-colors duration-200 ease-out',
    },
    variants: { size: { md: { base: 'text-sm' } } },
  },
  inputNumber: {
    defaultVariants: {
      color: 'neutral',
    },
    slots: {
      base: 'min-h-[var(--ui-control-height)] rounded-[var(--radius-sm)] placeholder:text-muted transition-colors duration-200 ease-out',
    },
    variants: {
      size: {
        md: { base: 'text-sm' },
      },
      orientation: {
        horizontal: {
          increment:
            '[&>button]:min-h-0 [&>button]:h-6 [&>button]:w-6 [&>button]:p-0 [&>button]:justify-center [&>button]:text-[var(--ui-text-muted)] [&>button:hover:not(:disabled)]:text-[var(--ui-text)] [&>button:disabled]:opacity-35',
          decrement:
            '[&>button]:min-h-0 [&>button]:h-6 [&>button]:w-6 [&>button]:p-0 [&>button]:justify-center [&>button]:text-[var(--ui-text-muted)] [&>button:hover:not(:disabled)]:text-[var(--ui-text)] [&>button:disabled]:opacity-35',
        },
        vertical: {
          increment:
            'top-px bottom-1/2 end-px pe-0 scale-100 w-[22px] border-s border-b border-[var(--ui-border-muted)] [&>button]:min-h-0 [&>button]:h-full [&>button]:w-full [&>button]:p-0 [&>button]:justify-center [&>button]:rounded-none [&>button]:rounded-se-[calc(var(--radius-sm)-1px)] [&>button]:text-[var(--ui-text-muted)] [&>button:hover:not(:disabled)]:text-[var(--ui-text)] [&>button:hover:not(:disabled)]:bg-[var(--app-fill-subtle)] [&>button:active:not(:disabled)]:bg-[var(--app-fill-hover)] [&>button:disabled]:opacity-35 [&_[data-slot=leadingIcon]]:size-3',
          decrement:
            'top-1/2 bottom-px end-px pe-0 scale-100 w-[22px] border-s border-[var(--ui-border-muted)] [&>button]:min-h-0 [&>button]:h-full [&>button]:w-full [&>button]:p-0 [&>button]:justify-center [&>button]:rounded-none [&>button]:rounded-ee-[calc(var(--radius-sm)-1px)] [&>button]:text-[var(--ui-text-muted)] [&>button:hover:not(:disabled)]:text-[var(--ui-text)] [&>button:hover:not(:disabled)]:bg-[var(--app-fill-subtle)] [&>button:active:not(:disabled)]:bg-[var(--app-fill-hover)] [&>button:disabled]:opacity-35 [&_[data-slot=leadingIcon]]:size-3',
        },
      },
    },
    compoundVariants: [
      { orientation: 'vertical', increment: true, size: 'md', class: { base: 'pe-8' } },
    ],
  },
  formField: {
    slots: {
      label: 'text-sm font-medium',
      description: 'text-xs',
      help: 'text-xs',
      error: 'text-xs',
    },
  },
  alert: {
    slots: {
      root: 'rounded-[var(--radius-md)] border border-[var(--ui-border)] px-3.5 py-2.5',
      description: 'text-xs',
    },
  },
  card: { slots: { root: 'rounded-[var(--radius-lg)]' } },
  badge: { slots: { base: 'rounded-[var(--radius-xs)]' } },
  checkbox: {
    slots: { base: 'rounded-[var(--radius-xs)] transition-colors duration-200 ease-out' },
  },
  switch: {
    defaultVariants: { size: 'sm' },
    slots: {
      // Off state must stay legible on white and dark cards: a visible track plus
      // a white knob with a hairline shadow (macOS switch), never knob == card.
      base: 'rounded-[var(--radius-sm)] transition-colors duration-200 ease-out data-[state=unchecked]:bg-[color-mix(in_srgb,var(--ui-text)_16%,transparent)]',
      thumb: 'rounded-[var(--radius-xs)] bg-white shadow-[0_0.5px_1.5px_rgba(0,0,0,0.3)]',
    },
  },
  tabs: {
    slots: {
      list: 'rounded-[var(--radius-md)] p-[3px]',
      trigger: 'rounded-[var(--radius-sm)] transition-colors duration-200 ease-out',
      indicator: 'rounded-[var(--radius-sm)]',
    },
    variants: {
      variant: {
        pill: {
          list: 'rounded-[var(--radius-md)]',
          trigger: 'before:rounded-[var(--radius-sm)]',
          indicator: 'rounded-[var(--radius-sm)]',
        },
      },
    },
  },
  textarea: {
    slots: {
      root: 'w-full',
      base: 'rounded-[var(--radius-sm)] leading-relaxed placeholder:text-muted transition-colors duration-200 ease-out',
    },
    variants: { size: { md: { base: 'text-sm' } } },
  },
  select: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] w-full rounded-[var(--radius-sm)] cursor-pointer transition-colors duration-200 ease-out',
      placeholder: 'text-muted',
      content:
        'z-[1200] rounded-[var(--radius-md)] border border-[var(--ui-border-accented)] shadow-(--shadow-popover)',
      item: 'before:rounded-[var(--radius-xs)] transition-colors duration-200 ease-out',
    },
    variants: { size: { md: { base: 'text-sm', item: 'text-sm' } } },
  },
  selectMenu: {
    slots: {
      base: 'min-h-[var(--ui-control-height)] w-full rounded-[var(--radius-sm)] transition-colors duration-200 ease-out',
      placeholder: 'text-muted',
      content:
        'z-[1200] rounded-[var(--radius-md)] border border-[var(--ui-border-accented)] shadow-(--shadow-popover)',
      item: 'before:rounded-[var(--radius-xs)] transition-colors duration-200 ease-out',
    },
    variants: { size: { md: { base: 'text-sm', item: 'text-sm' } } },
  },
  inputMenu: {
    slots: {
      base: 'placeholder:text-muted',
    },
  },
  dropdownMenu: {
    slots: {
      content:
        'z-[1200] rounded-[var(--radius-md)] border border-[var(--ui-border-accented)] shadow-(--shadow-popover)',
      item: 'before:rounded-[var(--radius-sm)] transition-colors duration-200 ease-out',
    },
  },
  tooltip: {
    slots: {
      content:
        'z-[1300] rounded-[var(--radius-sm)] border border-[var(--ui-border-accented)] shadow-none',
    },
  },
  popover: {
    slots: {
      content:
        'z-[1200] rounded-[var(--radius-md)] border border-[var(--ui-border-accented)] shadow-(--shadow-popover)',
    },
  },
} satisfies NonNullable<NuxtUIOptions['ui']>
