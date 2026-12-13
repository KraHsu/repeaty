import { describe, expect, it } from 'vitest'
import { renderMarkdown, renderReadingMarkdown } from './content'
import { cleanHtml } from './rich-html'
import { insertCloze } from './authoring'
import { cardViews, clozes } from './model'
import { fixture } from './test-fixtures'

describe('Markdown and math rendering', () => {
  it('renders structured Markdown and inline/block math, keeping code literal', () => {
    const html = renderMarkdown(
      '**Bold**\n\n- one\n- two\n\n$x^2$\n\n$$\n\\frac{1}{2}\n$$\n\n`$no math$`',
    )
    expect(html).toContain('<strong>Bold</strong>')
    expect(html).toContain('<ul>')
    expect(html).toContain('class="katex"')
    expect(html).toContain('class="katex-display"')
    expect(html).toContain('<code>$no math$</code>')
    expect(renderMarkdown('\\$5 and $10')).not.toContain('class="katex"')
    expect(renderMarkdown('$$x^2$$')).toContain('katex-display')
  })
  it('keeps HTML presentation but removes active content, unsafe links and remote resources', () => {
    const html = renderMarkdown(
      '<img src=x onerror=alert(1)>\n\n[x](javascript:alert%281%29) ![pic](https://example.com/a.png)\n\n$\\href{javascript:alert(1)}{click}$ $\\includegraphics{https://example.com/a.png}$',
    )
    expect(html).not.toMatch(/<script|onerror|href="javascript:|src="https?:|src="x"/i)
    expect(html).toContain('请使用附件')
    expect(renderMarkdown('[link](https://example.com)')).toContain('rel="noopener noreferrer"')
  })
  it('renders parenthesis and bracket math without touching code, escaped markers or unclosed expressions', () => {
    for (const source of ['\\(x^2\\)', '$x^2$'])
      expect(renderMarkdown('Before ' + source + ' after')).toContain('class="katex"')
    for (const source of ['\\[x^2\\]', '\\[\n\\frac{1}{2}\n\\]', '$$x^2$$'])
      expect(renderMarkdown(source)).toContain('class="katex-display"')
    expect(renderMarkdown('`\\(x\\)`')).not.toContain('class="katex"')
    expect(renderMarkdown('```tex\n\\[x\\]\n```')).not.toContain('class="katex-display"')
    expect(renderMarkdown('\\\\(x\\\\)')).not.toContain('class="katex"')
    expect(renderMarkdown('\\[unclosed')).not.toContain('class="katex"')
    const prose = renderMarkdown('$$a$$ and prose\n\nMiddle paragraph\n\n$$b$$')
    expect(prose).toContain('and prose')
    expect(prose).toContain('<p>Middle paragraph</p>')
    expect(prose.match(/class="katex-display"/g)).toHaveLength(2)
    const dual = renderMarkdown('$$a$$ text $$b$$')
    expect(dual).toContain('text')
    expect(dual).not.toContain('katex-error')
    expect(dual.match(/class="katex-display"/g)).toHaveLength(2)
    const dualBrackets = renderMarkdown('\\[a\\] text \\[b\\]')
    expect(dualBrackets).toContain('text')
    expect(dualBrackets).not.toContain('katex-error')
    expect(dualBrackets.match(/class="katex-display"/g)).toHaveLength(2)
    expect(renderMarkdown('$$')).not.toContain('class="katex"')
    const source = 'First\n\n\\[\nx^2\n\\]\n\nLast'
    expect(renderReadingMarkdown(source)).toContain(
      `data-reading-offset="${source.indexOf('Last')}"`,
    )
  })
  it('preserves inline styles and scopes stylesheets while blocking CSS resource loads and global selectors', () => {
    const html = renderMarkdown(
      '<style>.note, .topbar { color: red; background: url(https://example.invalid/x) } @import "https://example.invalid/s.css";</style>\n\n<div class="note" style="display: grid; gap: 12px; color: #123; background: linear-gradient(red, blue)">Styled <strong>HTML</strong></div>',
    )
    expect(html).toContain('display:grid')
    expect(html).toContain('gap:12px')
    expect(html).toContain('linear-gradient(red,blue)')
    expect(html).toMatch(/\[data-repeaty-content="content-\d+"\] \.topbar/)
    expect(html).not.toContain('url(')
    expect(html).not.toContain('@import')
    const variables = renderMarkdown(
      '<div style="--accent-1:#123;--gap_2:12px;color:var(--accent-1);gap:var(--gap_2)">Styled</div>',
    )
    expect(variables).toContain('--accent-1:#123')
    expect(variables).toContain('--gap_2:12px')
    expect(variables).toContain('color:var(--accent-1)')
    const unsafe = renderMarkdown(
      '<div id="app" name="location" data-reading-offset="100" style="background:image-set(\"https://example.invalid/x\" 1x)" onclick="alert(1)"><iframe srcdoc="bad"></iframe><script>alert(1)</script>Safe</div>',
    )
    expect(unsafe).not.toMatch(
      /id="app"|name=|data-reading-offset|onclick|<iframe|<script|image-set/,
    )
    expect(unsafe).toContain('Safe')
    expect(
      renderMarkdown('<div style="background:u\\72l(https://example.invalid/x)">Safe</div>'),
    ).not.toContain('style=')
  })
  it('blocks CSS scope escape combinators, nesting selectors, fixed positioning and extreme z-index', () => {
    const html = renderMarkdown(
      '<style>~ .sidebar { display: none } + .sibling { opacity: 0 } > .direct { color: red } & ~ .escape { color: red } .parent & { color: red } .ok, ~ .bad { color: blue; position: fixed; z-index: 999999 } .safe { position: relative; z-index: 5 } .neg { z-index: -10 } .auto { z-index: auto } .calc { z-index: calc(99999); position: var(--pos) }</style>\n\n<div style="position: fixed; z-index: 500; color: green">Card</div>',
    )
    expect(html).not.toContain('.sidebar')
    expect(html).not.toContain('.sibling')
    expect(html).not.toContain('.direct')
    expect(html).not.toContain('.escape')
    expect(html).not.toContain('.parent')
    expect(html).not.toContain('.bad')
    expect(html).not.toContain('position:fixed')
    expect(html).not.toContain('z-index:999999')
    expect(html).not.toContain('z-index:500')
    expect(html).not.toContain('calc(99999)')
    expect(html).not.toContain('var(--pos)')
    expect(html).toMatch(/\[data-repeaty-content="content-\d+"\] \.ok\{color:blue\}/)
    expect(html).toMatch(
      /\[data-repeaty-content="content-\d+"\] \.safe\{position:relative;z-index:5\}/,
    )
    expect(html).toMatch(/\[data-repeaty-content="content-\d+"\] \.neg\{z-index:-10\}/)
    expect(html).toMatch(/\[data-repeaty-content="content-\d+"\] \.auto\{z-index:auto\}/)
    expect(html).toContain('style="color:green"')
    const throwingResources = {
      size: 1,
      get() {
        throw new Error('resource-lookup-boom')
      },
    } as unknown as ReadonlyMap<string, string>
    expect(() => cleanHtml('<img src="secret">', 'leaked-scope', throwingResources)).toThrow(
      'resource-lookup-boom',
    )
    const afterThrow = cleanHtml('<style>.x { color: red }</style><img src="secret">', 'fresh')
    expect(afterThrow).toContain('[data-repeaty-content="fresh"] .x{color:red}')
    expect(afterThrow).not.toContain('leaked-scope')
    expect(afterThrow).not.toContain('src="secret"')
  })
  it('recovers from invalid math without crashing', () => {
    expect(renderMarkdown('$\\frac{$')).toContain('katex-error')
    expect(renderMarkdown('$$\nnot closed')).toContain('not closed')
  })
  it('renders Chinese punctuation at a closing strong marker without changing literal code or source offsets', () => {
    const source = '**中文：**中文中文\n\nSecond paragraph'
    expect(renderMarkdown(source)).toContain('<strong>中文：</strong> 中文中文')
    expect(renderMarkdown('**Note:**中文')).toContain('<strong>Note:</strong> 中文')
    expect(renderMarkdown('**中文：** 中文')).not.toContain('</strong>  ')
    expect(renderMarkdown('`**中文：**中文`')).toContain('<code>**中文：**中文</code>')
    expect(renderMarkdown('\\*\\*中文：\\*\\*中文')).not.toContain('<strong>')
    expect(renderMarkdown('```text\n**中文：**中文\n```')).not.toContain('<strong>')
    expect(renderMarkdown('[**中文：**中文](https://example.com/a**b)')).toContain(
      'href="https://example.com/a**b"',
    )
    expect(renderReadingMarkdown(source)).toContain(
      `data-reading-offset="${source.indexOf('Second')}"`,
    )
    expect(
      renderReadingMarkdown(source).replace(
        /<span data-reading-start="\d+" data-reading-stop="\d+">([^<]*)<\/span>/g,
        '$1',
      ),
    ).toContain('<strong>中文：</strong> 中文中文')
  })
  it('renders bold, italic, and strikethrough after Chinese commas and inside CJK punctuation', () => {
    expect(renderMarkdown('，**123**')).toContain('，<strong>123</strong>')
    expect(renderMarkdown('**甲**，**123**')).toContain('<strong>甲</strong>，<strong>123</strong>')
    expect(renderMarkdown('**甲**、**乙**、**丙**')).toContain(
      '<strong>甲</strong>、<strong>乙</strong>、<strong>丙</strong>',
    )
    expect(renderMarkdown('**中文：**，**123**')).toContain(
      '<strong>中文：</strong>，<strong>123</strong>',
    )
    expect(renderMarkdown('测试，**123**测试')).toContain('测试，<strong>123</strong>测试')
    expect(renderMarkdown('测试**“123”**测试')).toContain('测试<strong>“123”</strong>测试')
    expect(renderMarkdown('测试，**（123）**测试')).toContain('测试，<strong>（123）</strong>测试')
    expect(renderMarkdown('测试，**123%**测试')).toContain('测试，<strong>123%</strong>')
    expect(renderMarkdown('*甲*，*123*')).toContain('<em>甲</em>，<em>123</em>')
    expect(renderMarkdown('测试~~“123”~~测试')).toContain('测试<s>“123”</s>测试')
    expect(renderMarkdown('~~甲~~，~~123~~')).toContain('<s>甲</s>，<s>123</s>')
  })
  it('highlights explicit fence languages and aliases, safely falling back for unknown or oversized code', () => {
    expect(renderMarkdown('```python\ndef answer():\n    return 42\n```')).toContain('hljs-keyword')
    expect(renderMarkdown('```js\nconst answer = "<script>";\n```')).toContain('hljs-keyword')
    expect(renderMarkdown('```rust\nfn main() {}\n```')).toContain('hljs-keyword')
    const unknown = renderMarkdown('```unknown\n<script>alert(1)</script>\n```')
    expect(unknown).toContain('&lt;script&gt;')
    expect(unknown).not.toContain('<script>')
    expect(unknown).not.toContain('hljs-')
    expect(renderMarkdown('```\nconst plain = 1;\n```')).not.toContain('hljs-')
    expect(renderMarkdown('```python\n' + 'return 1\n'.repeat(15_000) + '```')).not.toContain(
      'hljs-keyword',
    )
  })
})
describe('cloze authoring', () => {
  it('extracts only the current deletion answers, separately from optional extra information', () => {
    const views = cardViews(
      fixture({
        type: 'cloze',
        front: '{{c1::Paris::city}} and {{c1::Lyon}} are in {{c2::France}}.',
        back: '',
      }),
    )
    expect(views[0]!.cloze).toEqual({
      answers: ['Paris', 'Lyon'],
      context: 'Paris and Lyon are in France.',
      extra: '',
    })
    expect(views[1]!.cloze?.answers).toEqual(['France'])
    expect(views[0]!.front).toBe('[city] and […] are in France.')
  })
  it('preserves legacy trailing backslashes and literal replacement metacharacters', () => {
    expect(clozes('{{c1::C:\\}}')[0]!.answer).toBe('C:\\')
    const [view] = cardViews(fixture({ type: 'cloze', front: '{{c1::$&::$`}}' }))
    expect(view!.front).toBe('[$`]')
    expect(view!.back).toContain('$&')
    expect(view!.back).not.toContain('{{c1::')
  })
  it('inserts selected text with next unused number and preserves surrounding content', () => {
    const text = '{{c1::Paris}} and Tokyo'
    const result = insertCloze(text, text.indexOf('Tokyo'), text.length)
    expect(result.text).toBe('{{c1::Paris}} and {{c2::Tokyo}}')
    expect(result.cursor).toBe(result.text.length)
    expect(() => insertCloze(text, 0, 0)).toThrow('选中')
    expect(() => insertCloze(text, 6, 11)).toThrow('嵌套')
    expect(() => insertCloze(text, 0, 13)).toThrow('嵌套')
  })
  it('allows balanced LaTeX braces in cloze answers without leaking the answer', () => {
    const source = 'Value: {{c1::$\\sqrt{\\frac{1}{2}}$::formula}} and {{c2::two}}'
    expect(clozes(source)).toHaveLength(2)
    const [first] = cardViews(fixture({ type: 'cloze', format: 'markdown', front: source }))
    expect(first!.front).toBe('Value: [formula] and two')
    expect(first!.back).toContain('$\\sqrt{\\frac{1}{2}}$')
    expect(renderMarkdown(first!.back)).toContain('katex')
    expect(() => clozes('{{c1::outer {{c2::inner}}}}')).toThrow('嵌套')
  })
})
