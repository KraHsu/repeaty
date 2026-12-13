// @vitest-environment happy-dom
import { createApp, h, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareSource } from '../../core/sources'
import { emptyLibrary } from '../../core/model'
import { now } from '../../core/test-fixtures'
import type { MaterialKnowledge } from '../../composables/material-knowledge'
import SourceContextSidebar from './SourceContextSidebar.vue'

vi.mock('../StudyPriorityField.vue', () => ({
  default: {
    name: 'StudyPriorityField',
    props: ['id', 'label', 'disabled', 'modelValue'],
    template:
      '<button :id="id" :aria-label="label" :disabled="disabled" type="button">{{ modelValue ?? "inherit" }}</button>',
  },
}))

vi.mock('../SourceLinks.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../SourceMetadata.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../SourceAnnotations.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../SourceExcerptList.vue', () => ({ default: { template: '<div />' } }))

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  document.body.replaceChildren()
})

describe('SourceContextSidebar', () => {
  it('disables study priority control while a round transition is moving', async () => {
    const prepared = prepareSource(
      { title: 'Round A', url: '', content: 'Body', format: 'plain' },
      now,
    )
    const library = { ...emptyLibrary(), sources: [prepared.source] }
    const host = document.createElement('div')
    document.body.append(host)
    const app = createApp({
      render: () =>
        h(SourceContextSidebar, {
          source: prepared.source,
          library,
          scope: 'local',
          knowledge: {} as MaterialKnowledge,
          busy: false,
          inRound: true,
          moving: true,
          arranging: false,
          today: '2026-10-18',
          text: 'Body',
          canLocate: true,
          canSetStudyPriority: true,
          linked: [],
          savedExcerpts: [],
          read: async () => 'Body',
        }),
    })
    app.mount(host)
    cleanups.push(() => {
      app.unmount()
      host.remove()
    })
    await nextTick()

    const priorityButton = host.querySelector<HTMLButtonElement>('#source-study-priority')
    expect(priorityButton).not.toBeNull()
    expect(priorityButton!.disabled).toBe(true)
  })
})
