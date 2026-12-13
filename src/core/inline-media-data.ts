import { z } from 'zod'
import { materialPathSchema } from './material-data'

export const inlineMediaSchema = z
  .array(
    z.object({
      url: z.string().min(1).max(2048),
      path: materialPathSchema.refine((value) => value.length <= 1024 && /^assets\//.test(value)),
      mediaId: z.string().min(1).max(150),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  )
  .max(64)
export type InlineMedia = z.infer<typeof inlineMediaSchema>
