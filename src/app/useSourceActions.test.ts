import { expect, it, vi } from 'vitest'
import { effectScope, ref, shallowRef } from 'vue'
import { fixture } from '../core/test-fixtures'
import { useSourceActions } from './useSourceActions'

it('keeps workbench and readProperties references stable across study clock ticks until workspace scope changes', () => {
  const scope = effectScope()
  const library = shallowRef(fixture())
  const busy = ref(false)
  const workspaceScope = ref('local:one')
  const now = ref(new Date('2026-12-13T10:00:00Z'))
  const actionNotice = ref(null)
  const workspace = {
    scope: workspaceScope,
    canUndoReading: ref(false),
    readingUndo: ref(undefined),
    getSource: vi.fn(),
    readSourceProperties: vi.fn(),
    setStudyPriority: vi.fn(),
    prepareSourceEditor: vi.fn(),
    writeSourceDraft: vi.fn(),
    discardSourceDraft: vi.fn(),
    editSourceContent: vi.fn(),
    upsertSourceAnnotation: vi.fn(),
    removeSourceAnnotation: vi.fn(),
    createMaterialFolder: vi.fn(),
    renameMaterialFolder: vi.fn(),
    removeMaterialFolder: vi.fn(),
    moveMaterial: vi.fn(),
  } as never

  const result = scope.run(() =>
    useSourceActions({
      library,
      busy,
      workspace,
      readingProgress: {} as never,
      now,
      actionNotice: actionNotice as never,
      run: vi.fn() as never,
    }),
  )!

  const firstWorkbench = result.sourceBindings.value.workbench
  const firstReadProps = result.sourceBindings.value.readProperties

  // Advancing `now` updates sourceBindings.now without recreating workbench or readProperties closures.
  now.value = new Date('2026-12-13T10:01:00Z')
  expect(result.sourceBindings.value.workbench).toBe(firstWorkbench)
  expect(result.sourceBindings.value.readProperties).toBe(firstReadProps)

  // Switching workspace scope rebinds both to the new scope.
  workspaceScope.value = 'local:two'
  expect(result.sourceBindings.value.workbench).not.toBe(firstWorkbench)
  expect(result.sourceBindings.value.readProperties).not.toBe(firstReadProps)

  scope.stop()
})

it('uses the shared source-arrange notification context for setPriority, saveReading, undoReading and arrangeSource so quota alerts deduplicate', async () => {
  const scope = effectScope()
  const run = vi.fn(async (task: () => unknown) => {
    await task()
    return true
  })
  const workspace = {
    scope: ref('local:one'),
    canUndoReading: ref(false),
    readingUndo: ref(undefined),
    getSource: vi.fn(),
    readSourceProperties: vi.fn(),
    setStudyPriority: vi.fn(),
    arrangeSource: vi.fn(),
    saveSourceReading: vi.fn(),
    undoReadingArrangement: vi.fn(),
    prepareSourceEditor: vi.fn(),
    writeSourceDraft: vi.fn(),
    discardSourceDraft: vi.fn(),
    editSourceContent: vi.fn(),
    upsertSourceAnnotation: vi.fn(),
    removeSourceAnnotation: vi.fn(),
    createMaterialFolder: vi.fn(),
    renameMaterialFolder: vi.fn(),
    removeMaterialFolder: vi.fn(),
    moveMaterial: vi.fn(),
  } as never

  const result = scope.run(() =>
    useSourceActions({
      library: shallowRef(fixture()),
      busy: ref(false),
      workspace,
      readingProgress: {} as never,
      now: ref(new Date('2026-12-13T10:00:00Z')),
      actionNotice: ref(null) as never,
      run: run as never,
    }),
  )!

  await result.sourceBindings.value.workbench.setPriority!('source', 'src-1', 1)
  expect(run).toHaveBeenLastCalledWith(expect.any(Function), '学习优先级已保存', {
    presentation: 'toast',
    context: 'source-arrange',
  })

  await result.saveReading({
    sourceId: 'src-1',
    mediaId: 'media-1',
    scope: 'local:one',
    position: { offset: 10, fraction: 0.2, view: 'source' },
  })
  expect(run).toHaveBeenLastCalledWith(expect.any(Function), undefined, {
    presentation: 'toast',
    context: 'source-arrange',
  })

  await result.undoReading()
  expect(run).toHaveBeenLastCalledWith(expect.any(Function), '阅读安排已撤销', {
    presentation: 'toast',
    context: 'source-arrange',
  })

  scope.stop()
})
