import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useEditor, EditorContent, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Image from '@tiptap/extension-image'
import LinkExt from '@tiptap/extension-link'
import Underline from '@tiptap/extension-underline'
import TextStyle from '@tiptap/extension-text-style'
import { Color } from '@tiptap/extension-color'
import FontFamily from '@tiptap/extension-font-family'
import TextAlign from '@tiptap/extension-text-align'
import Placeholder from '@tiptap/extension-placeholder'
import { TextSelection } from '@tiptap/pm/state'
import { Fragment, Slice } from '@tiptap/pm/model'
import { dropPoint } from '@tiptap/pm/transform'
import { useStore } from '../context/StoreContext'
import { can } from '../lib/roles'
import { SECTIONS } from '../data/sections'
import { uploadImage, oldSlugsReady } from '../lib/supabase'
import { ROLE_CHOICES, creditsForEditing, creditList } from '../lib/credits'
import { TitleText, plainTitle, toggleStrike } from '../lib/title'
import NotFound from './NotFound'

// Each credit row carries a key of its own. Indexes won't do: remove the middle
// of three rows and every row below it shifts up, so React would match the
// wrong input to the wrong credit and leave the cursor in the wrong box. The
// key never reaches the database — creditList() keeps only role and name.
let creditSeq = 0
const newCreditRow = (row) => ({ role: '', name: '', ...row, key: `c${creditSeq++}` })
const withRowKeys = (rows) => rows.map(newCreditRow)

const PALETTE = [
  { name: 'Black', value: '#0a0a0a' },
  { name: 'Yellow', value: '#ffed00' },
  { name: 'Red', value: '#f73630' },
  { name: 'Pink', value: '#ff10a3' },
  { name: 'Brat green', value: '#8acd01' },
  { name: 'Orange', value: '#fc4c00' },
  { name: 'Grey', value: '#737373' },
]

const FONTS = [
  { label: 'Body — Montserrat', value: '' },
  { label: 'Display — League Spartan', value: "'League Spartan', sans-serif" },
  { label: 'Serif — Times', value: "'Times New Roman', Times, serif" },
  { label: 'Helvetica', value: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
]

const slugify = (t) =>
  t.toLowerCase().replace(/[’'"“”.,!?:;()]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')


// The credit is stored on the image itself, as its alt text, and the article
// page draws the caption from there. It used to be inserted as a separate
// italic paragraph, which looked different from every migrated article and
// came adrift from its image the moment anyone edited around it.
//
// In the Studio every image carries its own credit box underneath it, so a
// credit can be added or corrected at any time by typing into it — no pop-up
// when the image goes in, and no re-uploading to fix a typo. What gets saved is
// still a plain <img alt="…">; the box exists only in the editor.
function ImageWithCredit({ node, editor, getPos }) {
  const alt = node.attrs.alt || ''
  const inputRef = useRef(null)
  // Kept locally while typing: the round trip through the document re-renders
  // this view a beat later, and a controlled input fed from that would throw
  // the caret to the end on every keystroke.
  const [value, setValue] = useState(alt)
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setValue(alt)
  }, [alt])

  const setCredit = (v) => {
    setValue(v)
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos !== 'number' || !editor.isEditable) return
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'alt', v))
  }

  return (
    <NodeViewWrapper className="img-credit-wrap">
      <img src={node.attrs.src} alt={alt} title={node.attrs.title || undefined} />
      <input
        ref={inputRef}
        className={`img-credit-input${value.trim() ? '' : ' is-empty'}`}
        value={value}
        onChange={(e) => setCredit(e.target.value)}
        onBlur={() => value !== value.trim() && setCredit(value.trim())}
        onKeyDown={(e) => {
          // Enter or Escape hands the cursor back to the story, just below.
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          e.preventDefault()
          const pos = getPos()
          if (typeof pos === 'number') editor.chain().focus(pos + node.nodeSize).run()
        }}
        placeholder="Add photo credit (shown under the image)…"
        aria-label="Photo credit"
        spellCheck
      />
    </NodeViewWrapper>
  )
}

const ImageExt = Image.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ImageWithCredit)
  },
})

const imageFiles = (data) => Array.from(data?.files || []).filter((f) => f.type.startsWith('image/'))

// Where the image with this src sits now. Found by src rather than kept as a
// position: the writer keeps typing while it uploads, and every keystroke above
// it moves it.
function findImage(doc, src) {
  let at = null
  doc.descendants((n, p) => {
    if (n.type.name === 'image' && n.attrs.src === src) at = p
  })
  return at
}

// Pasted and dropped images go to the same bucket as the toolbar's upload. Each
// shows at once from a local blob: URL, dimmed while it uploads, then has its
// src swapped for the bucket URL — or is taken out again if the upload fails,
// so a blob: URL, which dies with the tab, never reaches the database.
function insertImageFiles(view, files, pos) {
  files.forEach(async (file) => {
    const local = URL.createObjectURL(file)
    const { schema, tr } = view.state
    const node = schema.nodes.image.create({ src: local, alt: '' })
    if (pos == null) tr.replaceSelectionWith(node)
    // Dropped mid-paragraph, an image would split it and leave an empty
    // paragraph behind; dropPoint moves it to the nearest gap between blocks.
    else tr.insert(dropPoint(tr.doc, pos, new Slice(Fragment.from(node), 0, 0)) ?? pos, node)
    // Left alone, the new image stays selected and the next key typed replaces
    // it. Put the cursor after it, in a paragraph of its own if there isn't one.
    const end = findImage(tr.doc, local) + node.nodeSize
    if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, schema.nodes.paragraph.create())
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)))

    const replace = (attrs) => {
      if (view.isDestroyed) return
      const at = findImage(view.state.doc, local)
      if (at == null) return
      const t = view.state.tr
      view.dispatch(attrs ? t.setNodeMarkup(at, undefined, { ...t.doc.nodeAt(at).attrs, ...attrs }) : t.delete(at, at + 1))
    }

    try {
      const src = await uploadImage(file)
      replace({ src })
    } catch (err) {
      replace(null)
      alert(err.message)
    } finally {
      URL.revokeObjectURL(local)
    }
  })
}

function Toolbar({ editor }) {
  const fileInputRef = useRef(null)
  if (!editor) return null

  const setLink = () => {
    if (editor.isActive('link')) return editor.chain().focus().unsetLink().run()
    const url = window.prompt('Link URL (https://…)')
    if (url) editor.chain().focus().setLink({ href: url }).run()
  }

  const addImageByUrl = () => {
    const url = window.prompt('Image URL')
    if (!url) return
    editor.chain().focus().setImage({ src: url, alt: '' }).run()
  }

  const addImageByUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    try {
      const url = await uploadImage(file)
      editor.chain().focus().setImage({ src: url, alt: '' }).run()
    } catch (err) {
      alert(err.message)
    }
  }

  const currentFont = FONTS.find((f) => f.value && editor.isActive('textStyle', { fontFamily: f.value }))?.value ?? ''

  const blockValue = editor.isActive('heading', { level: 2 })
    ? 'h2'
    : editor.isActive('heading', { level: 3 })
      ? 'h3'
      : 'p'

  const setBlock = (v) => {
    const chain = editor.chain().focus()
    if (v === 'h2') chain.setHeading({ level: 2 }).run()
    else if (v === 'h3') chain.setHeading({ level: 3 }).run()
    else chain.setParagraph().run()
  }

  return (
    <div className="tt-toolbar">
      <div className="tt-group">
        <select className="tt-select" value={blockValue} onChange={(e) => setBlock(e.target.value)}>
          <option value="p">Paragraph</option>
          <option value="h2">Heading</option>
          <option value="h3">Subheading</option>
        </select>
        <select
          className="tt-select"
          value={currentFont}
          onChange={(e) => {
            const v = e.target.value
            if (v) editor.chain().focus().setFontFamily(v).run()
            else editor.chain().focus().unsetFontFamily().run()
          }}
        >
          {FONTS.map((f) => (
            <option key={f.label} value={f.value}>{f.label}</option>
          ))}
        </select>
      </div>

      <div className="tt-group">
        <button type="button" className={`tt-btn ${editor.isActive('bold') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleBold().run()} title="Bold"><b>B</b></button>
        <button type="button" className={`tt-btn ${editor.isActive('italic') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic"><i>I</i></button>
        <button type="button" className={`tt-btn ${editor.isActive('underline') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleUnderline().run()} title="Underline"><u>U</u></button>
        <button type="button" className={`tt-btn ${editor.isActive('strike') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleStrike().run()} title="Strikethrough"><s>S</s></button>
      </div>

      <div className="tt-group">
        {PALETTE.map((c) => (
          <button
            key={c.value}
            type="button"
            className="tt-swatch"
            style={{ background: c.value, outline: editor.isActive('textStyle', { color: c.value }) ? '2px solid var(--pink)' : 'none', outlineOffset: 2 }}
            title={`Text colour: ${c.name}`}
            onClick={() => editor.chain().focus().setColor(c.value).run()}
          />
        ))}
        <button
          type="button"
          className="tt-swatch clear-swatch"
          title="Clear text colour"
          onClick={() => editor.chain().focus().unsetColor().run()}
        />
      </div>

      <div className="tt-group">
        <button type="button" className={`tt-btn ${editor.isActive('blockquote') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleBlockquote().run()} title="Pull quote">❝</button>
        <button type="button" className={`tt-btn ${editor.isActive('bulletList') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleBulletList().run()} title="Bullet list">•≡</button>
        <button type="button" className={`tt-btn ${editor.isActive('orderedList') ? 'on' : ''}`} onClick={() => editor.chain().focus().toggleOrderedList().run()} title="Numbered list">1≡</button>
        <button type="button" className="tt-btn" onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Divider">—</button>
      </div>

      <div className="tt-group">
        <button type="button" className={`tt-btn ${editor.isActive({ textAlign: 'left' }) ? 'on' : ''}`} onClick={() => editor.chain().focus().setTextAlign('left').run()} title="Align left">⇤</button>
        <button type="button" className={`tt-btn ${editor.isActive({ textAlign: 'center' }) ? 'on' : ''}`} onClick={() => editor.chain().focus().setTextAlign('center').run()} title="Align centre">↔</button>
        <button type="button" className={`tt-btn ${editor.isActive({ textAlign: 'right' }) ? 'on' : ''}`} onClick={() => editor.chain().focus().setTextAlign('right').run()} title="Align right">⇥</button>
      </div>

      <div className="tt-group">
        <button type="button" className={`tt-btn ${editor.isActive('link') ? 'on' : ''}`} onClick={setLink} title="Link / unlink">🔗</button>
        <button type="button" className="tt-btn" onClick={addImageByUrl} title="Insert image from URL">🖼</button>
        <button type="button" className="tt-btn" onClick={() => fileInputRef.current?.click()} title="Upload image">⇪🖼</button>
        <input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={addImageByUpload} />
      </div>

      <div className="tt-group">
        <button type="button" className="tt-btn" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()} title="Clear formatting">⌫</button>
        <button type="button" className="tt-btn" onClick={() => editor.chain().focus().undo().run()} title="Undo">↺</button>
        <button type="button" className="tt-btn" onClick={() => editor.chain().focus().redo().run()} title="Redo">↻</button>
      </div>
    </div>
  )
}

function EditorForm({ existing }) {
  const { user, articles, saveArticle, deleteArticle } = useStore()
  const navigate = useNavigate()
  const isNew = !existing

  const [title, setTitle] = useState(existing?.title || '')
  const titleRef = useRef(null)
  const [slugInput, setSlugInput] = useState(existing?.slug || '')
  const [dek, setDek] = useState(existing?.dek || '')
  const [section, setSection] = useState(existing?.section || 'music')
  const [author, setAuthor] = useState(existing?.author || user.name)
  const [date, setDate] = useState(existing?.date || new Date().toISOString().slice(0, 10))
  const [readTime, setReadTime] = useState(existing?.readTime || 4)
  const [cover, setCover] = useState(existing?.cover || '')
  const [coverCredit, setCoverCredit] = useState(existing?.coverCredit || '')
  const [tags, setTags] = useState((existing?.tags || []).join(', '))
  const [featured, setFeatured] = useState(existing?.featured || false)
  const [status, setStatus] = useState(existing?.status || 'draft')
  const [credits, setCredits] = useState(() => withRowKeys(creditsForEditing(existing?.credits)))
  const [savedFlash, setSavedFlash] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)

  const editor = useEditor({
    extensions: [
      StarterKit,
      Underline,
      ImageExt,
      LinkExt.configure({ openOnClick: false }),
      TextStyle,
      Color,
      FontFamily,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: 'Start writing the story…' }),
    ],
    content: existing?.body || '',
    editorProps: {
      handlePaste: (view, event) => {
        const files = imageFiles(event.clipboardData)
        // Word and Google Docs put a picture of the copied selection on the
        // clipboard beside its text. The text is what was meant.
        if (!files.length || event.clipboardData.getData('text/plain')) return false
        insertImageFiles(view, files)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = imageFiles(event.dataTransfer)
        if (moved || !files.length) return false
        insertImageFiles(view, files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
        return true
      },
    },
  })

  const onCoverUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setBusy(true)
    try {
      setCover(await uploadImage(file))
    } catch (err) {
      setSaveError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // Credits are edited by index rather than by role, because two rows may carry
  // the same role — two co-editors is the case that started all this.
  const updateCredit = (i, key, value) =>
    setCredits((rows) => rows.map((r, n) => (n === i ? { ...r, [key]: value } : r)))

  const addCredit = () => setCredits((rows) => [...rows, newCreditRow()])

  // Removing the last row would leave no way back to adding one, so the panel
  // always keeps an empty row to type into.
  const removeCredit = (i) =>
    setCredits((rows) => (rows.length > 1 ? rows.filter((_, n) => n !== i) : [newCreditRow()]))

  // Strikes the selected words through, or restores them if they already are.
  // The selection is put back afterwards so a second press undoes the first.
  const strikeTitle = () => {
    const el = titleRef.current
    if (!el) return
    const next = toggleStrike(title, el.selectionStart, el.selectionEnd)
    if (!next) return el.focus()
    setTitle(next.title)
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(next.start, next.end)
    })
  }

  const save = async () => {
    if (!title.trim()) return alert('Give the article a title first.')
    if (!editor) return
    if (editor.getHTML().includes('src="blob:')) return alert('An image is still uploading — save again once it has finished.')

    // The URL is made from the title when the box is left blank. A URL another
    // article has, or once had, gets a number added rather than taking over
    // its links.
    const base = slugify(slugInput) || existing?.slug || slugify(plainTitle(title)) || 'untitled'
    const taken = (s) => articles.some((a) => a.id !== existing?.id && (a.slug === s || a.oldSlugs?.includes(s)))
    let slug = base
    let i = 2
    while (taken(slug)) slug = `${base}-${i++}`

    // Links to the old URL are already out there, so it is kept and redirects
    // here. Without the old_slugs column there is nowhere to keep it.
    let oldSlugs = existing?.oldSlugs || []
    if (existing && slug !== existing.slug) {
      if (
        !oldSlugsReady() &&
        !window.confirm('Links to the old URL will stop working until supabase/old-slugs.sql has been run. Change the URL anyway?')
      ) return
      oldSlugs = [...oldSlugs.filter((s) => s !== slug), existing.slug]
    }

    const article = {
      id: existing?.id || null, // null → the database generates the id
      slug,
      oldSlugs,
      title: title.trim(),
      dek: dek.trim(),
      section,
      author: author.trim() || user.name,
      date,
      readTime: Number(readTime) || 4,
      cover: cover.trim(),
      coverCredit: coverCredit.trim(),
      tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
      featured: can(user, 'feature') ? featured : existing?.featured || false,
      // Carried through untouched — it's toggled from the Studio list.
      mustRead: existing?.mustRead || false,
      status,
      // Only what was actually typed. Blank rows are dropped rather than saved
      // as empty credits, and nothing is inferred from who is logged in.
      credits: creditList(credits),
      body: editor.getHTML(),
    }

    setBusy(true)
    setSaveError('')
    const res = await saveArticle(article)
    setBusy(false)

    if (!res.ok) {
      setSaveError(res.error)
      return
    }
    setSlugInput(res.article.slug)
    setSavedFlash(true)
    setTimeout(() => setSavedFlash(false), 2500)
    if (isNew) navigate(`/studio/edit/${res.article.id}`, { replace: true })
  }

  const remove = async () => {
    if (!existing) return
    if (window.confirm(`Delete “${plainTitle(existing.title)}”? This cannot be undone.`)) {
      const res = await deleteArticle(existing.id)
      if (!res.ok) return setSaveError(res.error)
      navigate('/studio')
    }
  }

  return (
    <div className="editor-page">
      <div className="editor-topbar">
        <Link className="back" to="/studio">← Back to Studio</Link>
        <span className="spacer" />
        {savedFlash && <span className="saved-flash">✓ Saved</span>}
        {existing && (
          <Link className="btn-ghost" to={`/article/${existing.slug}`}>View live</Link>
        )}
        <button className="btn-primary" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : status === 'published' ? 'Save & publish' : 'Save draft'}
        </button>
      </div>

      {saveError && <div className="login-error">{saveError}</div>}

      <div className="editor-grid">
        <div>
          <textarea
            ref={titleRef}
            className="title-input"
            rows={2}
            placeholder="ARTICLE TITLE"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              // The same shortcut as strikethrough in the body below.
              if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'x') {
                e.preventDefault()
                strikeTitle()
              }
            }}
          />
          <div className="title-tools">
            <button type="button" className="tt-btn" onClick={strikeTitle} title="Strike through the selected words (⌘⇧X)">
              <s>S</s>
            </button>
            {title.includes('~~') ? (
              <span className="title-preview">Shows as: <TitleText title={title} /></span>
            ) : (
              <span className="title-hint">Select words in the title to strike them through.</span>
            )}
          </div>
          <textarea
            className="dek-input"
            rows={2}
            placeholder="Dek — the one-sentence hook shown under the title and on cards…"
            value={dek}
            onChange={(e) => setDek(e.target.value)}
          />

          <Toolbar editor={editor} />
          <div className="editor-body">
            <EditorContent editor={editor} className="tiptap-wrap" />
          </div>
        </div>

        <aside className="meta-panel">
          <h3>Article settings</h3>

          <div className="cover-preview">
            {cover ? <img src={cover} alt="Cover preview" /> : <span>No cover yet</span>}
          </div>
          <div className="field">
            <label>Cover image URL</label>
            <input value={cover} onChange={(e) => setCover(e.target.value)} placeholder="https://…" />
          </div>
          <div className="upload-row">
            <label className="btn-ghost">
              Upload cover
              <input type="file" accept="image/*" onChange={onCoverUpload} />
            </label>
          </div>
          <div className="field">
            <label>Cover credit</label>
            <input value={coverCredit} onChange={(e) => setCoverCredit(e.target.value)} placeholder="Photographer / source" />
          </div>

          <div className="field">
            <label>URL</label>
            <div className="slug-input">
              <span>/article/</span>
              <input
                value={slugInput}
                onChange={(e) => setSlugInput(e.target.value)}
                onBlur={() => setSlugInput((s) => slugify(s))}
                placeholder={slugify(plainTitle(title)) || 'made-from-the-title'}
              />
            </div>
            {slugInput && slugify(plainTitle(title)) && slugInput !== slugify(plainTitle(title)) && (
              <button type="button" className="btn-ghost slug-match" onClick={() => setSlugInput(slugify(plainTitle(title)))}>
                Match title
              </button>
            )}
            <p className="hint">
              {!existing
                ? 'Left blank, it is made from the title.'
                : oldSlugsReady()
                  ? 'Change it and the old URL redirects here.'
                  : 'Changing it breaks links to the old URL until supabase/old-slugs.sql has been run.'}
            </p>
          </div>

          <div className="field">
            <label>Section</label>
            <select value={section} onChange={(e) => setSection(e.target.value)}>
              {SECTIONS.map((s) => (
                <option key={s.slug} value={s.slug}>{s.name}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Author</label>
            <input value={author} onChange={(e) => setAuthor(e.target.value)} />
            <p className="hint">The byline, on cards and at the top of the article.</p>
          </div>

          {/* The masthead at the foot of the article. A list rather than fixed
              writer/editor/chief boxes, because an article can have two
              editors, a photographer and an illustrator — and because fixed
              boxes meant the editor was never visible enough to correct. */}
          <div className="field">
            <label>Credits</label>
            {credits.map((c, i) => (
              <div className="credit-row" key={c.key}>
                <input
                  list="credit-roles"
                  className="credit-role"
                  value={c.role}
                  onChange={(e) => updateCredit(i, 'role', e.target.value)}
                  placeholder="Role"
                  spellCheck="false"
                />
                <input
                  className="credit-name"
                  value={c.name}
                  onChange={(e) => updateCredit(i, 'name', e.target.value)}
                  placeholder="Name"
                />
                <button
                  type="button"
                  className="credit-remove"
                  onClick={() => removeCredit(i)}
                  title="Remove this credit"
                  aria-label={`Remove ${c.role || 'credit'}`}
                >
                  ×
                </button>
              </div>
            ))}
            {/* Suggestions, not a fixed menu — the field still takes any text. */}
            <datalist id="credit-roles">
              {ROLE_CHOICES.map((r) => <option key={r} value={r} />)}
            </datalist>
            <button type="button" className="btn-ghost credit-add" onClick={addCredit}>
              + Add credit
            </button>
            <p className="hint">
              Anyone left blank is simply not shown. Nothing here is filled in from
              your login — an article you type up is often not one you wrote or edited.
            </p>
          </div>
          <div className="field">
            <label>Publish date</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="field">
            <label>Read time (minutes)</label>
            <input type="number" min="1" max="60" value={readTime} onChange={(e) => setReadTime(e.target.value)} />
          </div>
          <div className="field">
            <label>Tags (comma-separated)</label>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Local Music, Interview" />
          </div>
          <div className="field">
            <label>Status</label>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="draft">Draft — hidden from readers</option>
              <option value="published">Published — live on the site</option>
            </select>
          </div>

          <label className="check-row" title={can(user, 'feature') ? '' : 'Only the Web Manager can feature articles'}>
            <input
              type="checkbox"
              checked={featured}
              disabled={!can(user, 'feature')}
              onChange={(e) => setFeatured(e.target.checked)}
            />
            Feature in the landing carousel
          </label>

          {/* Must Read is ticked in the Studio list, not here — it's a call you
              make comparing a section's articles against each other, which
              means seeing them side by side. */}

          <div className="meta-actions">
            <button className="btn-primary" onClick={save} disabled={busy}>
              {busy ? 'Saving…' : status === 'published' ? 'Save & publish' : 'Save draft'}
            </button>
            {existing && can(user, 'delete', existing) && (
              <button className="btn-danger" onClick={remove}>Delete article</button>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

export default function Editor() {
  const { id } = useParams()
  const { getArticle } = useStore()
  const existing = id ? getArticle(id) : null
  if (id && !existing) return <NotFound />
  // key forces a clean remount when switching between articles
  return <EditorForm key={id || 'new'} existing={existing} />
}
