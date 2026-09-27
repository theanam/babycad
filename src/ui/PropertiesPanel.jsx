import { useMemo, useRef, useState } from 'react'
import { bottomOf, useScene } from '../scene/sceneStore'
import { AXES } from '../scene/axes'
import { useLive } from '../scene/liveStore'
import { angleStepFor, COLOR_NAME, PALETTE, SNAP } from '../constants'
import { getShapeDef, SHAPE_LABEL, shownParams } from '../shapes'
import { ColorDot, CombineIcon, CopyIcon, DrawIcon, FollowIcon, LockIcon, ResetIcon, SplitIcon, TrashIcon } from './icons'
import ParamMenu from './ParamMenu'
import { useUI } from '../state/ui'
import { meshInfo } from '../shapes/meshStore'
import { digestSketch } from '../shapes/sketch/doc'
import { sameParamValue } from '../shapes/params'
import { sketchBounds } from '../shapes/sketch/flatten'
import { nearestNeighbour } from '../scene/neighbour'
import { meshes } from '../scene/meshRegistry'
import { spotOf } from '../scene/spots'
import { isFontReady, useFonts } from '../shapes/fontStore'
import { toast } from './Toast'

const DEG = 180 / Math.PI

/**
 * How big a drawing came out, measured once per drawing rather than on every
 * render: measuring means flattening every curve in it, and the rail
 * re-renders on every frame of a slider drag. Keyed on the digest, which is
 * what says two documents are the same one.
 */
const measuredSketches = new Map()
const sizeOfSketch = (doc) => {
  const key = digestSketch(doc)
  if (!measuredSketches.has(key)) {
    if (measuredSketches.size > 32) measuredSketches.clear()
    measuredSketches.set(key, sketchBounds(doc))
  }
  return measuredSketches.get(key)
}
const round = (n, places = 2) => {
  const v = Number(n.toFixed(places))
  return Object.is(v, -0) ? 0 : v
}
const replaceAt = (triple, index, value) => triple.map((v, i) => (i === index ? value : v))

/**
 * A number you can type into or step. The draft is held locally while the
 * field has focus so typing "1.7" doesn't get rewritten after the "1".
 */
function NumField({ label, value, step, onCommit, disabled, suffix, hint }) {
  const [draft, setDraft] = useState(null)
  const shown = draft ?? (value == null ? '' : String(round(value)))

  const commit = (raw) => {
    setDraft(null)
    const n = parseFloat(raw)
    if (Number.isFinite(n)) onCommit(n)
  }

  return (
    <label className={`numfield${label ? '' : ' bare'}`} title={hint}>
      {label && <span className="numfield-axis">{label}</span>}
      <input
        type="text"
        inputMode="decimal"
        value={shown}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setDraft(null)
            e.currentTarget.blur()
          }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            if (value != null) onCommit(value + (e.key === 'ArrowUp' ? step : -step))
          }
        }}
      />
      {suffix && <span className="numfield-suffix">{suffix}</span>}
    </label>
  )
}

function Row({ title, children }) {
  return (
    <div className="prop-row">
      <div className="prop-label">{title}</div>
      <div className="prop-fields">{children}</div>
    </div>
  )
}

/* ------------------------------------------------------ shape parameters -- */

/**
 * One parameter, rendered from its spec. Numbers get a field *and* a slider:
 * the field is how you hit an exact tooth count, the slider is how you find
 * out what a helix angle even does. Dragging the slider rebuilds the geometry
 * live and lands a single undo entry when you let go.
 */
function ParamField({
  spec,
  value,
  mixed,
  variable,
  variables,
  onEdit,
  onBegin,
  onPreview,
  onCommit,
  onRelease,
  onPromote,
  onBind,
  onUnbind,
}) {
  // Re-renders when a typeface arrives, so "fetching…" clears itself.
  useFonts((f) => f.generation)

  const menu = (
    <ParamMenu
      spec={spec}
      variable={variable}
      variables={variables}
      onPromote={onPromote}
      onBind={onBind}
      onUnbind={onUnbind}
    />
  )

  /* Bound: the variable owns the value, so the control is replaced by the
     variable's name. Editing it here would either fight the variable or
     silently break the link — unlinking is in the menu, deliberately. */
  if (variable) {
    return (
      <div className="param linked">
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
          <button
            className="param-chip"
            onClick={() => useUI.getState().revealVariable(variable.id)}
            title={`Follows "${variable.name}" — open it in Variables`}
          >
            {variable.name}
          </button>
          {menu}
        </div>
        <div className="param-readout">
          = {formatValue(spec, value)}
          {spec.unit ?? ''}
        </div>
      </div>
    )
  }

  // A handful of options reads best as a row of buttons; fourteen typefaces
  // does not. Past four, the same choice becomes a menu.
  if (spec.kind === 'choice' && spec.options.length > 4) {
    // Only the typefaces are fetched, and only they can be pending.
    const waiting = spec.key === 'font' && !mixed && value && !isFontReady(value)
    return (
      <div className="param">
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
          {/* Always rendered, empty or not: it holds the middle column open so
              the variable button lines up with the ones on numbered rows. */}
          <span className="param-loading">{waiting ? 'fetching…' : ''}</span>
          {menu}
        </div>
        <select
          className="param-select"
          value={mixed ? '' : value}
          aria-label={spec.label}
          onChange={(e) => onCommit(e.target.value)}
        >
          {mixed && <option value="">Mixed</option>}
          {spec.options.map((o) => (
            <option key={String(o.value)} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    )
  }

  if (spec.kind === 'choice') {
    return (
      <div className="param">
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
          {menu}
        </div>
        <div className="param-seg" role="group" aria-label={spec.label}>
          {spec.options.map((o) => (
            <button
              key={String(o.value)}
              className={`param-seg-btn${!mixed && o.value === value ? ' on' : ''}`}
              title={`${spec.label}: ${o.label}`}
              aria-pressed={!mixed && o.value === value}
              onClick={() => onCommit(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
    )
  }

  // An imported model has no numbers to show: it is the triangles that came out
  // of the file. Naming the file is the useful thing — it says which part this
  // block is — and there is nothing here to type into.
  if (spec.kind === 'mesh') {
    const model = meshInfo(value)
    return (
      <div className="param">
        {/* No variable button: no kind of variable can drive a model, so it
            would be a button that never did anything. */}
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
        </div>
        <div className="param-readout" title={model ? `${model.triangles} triangles` : undefined}>
          {model ? `${model.name} · ${model.triangles.toLocaleString()} triangles` : 'missing'}
        </div>
      </div>
    )
  }

  // A drawing has no numbers of its own to put here — it *is* the outline, and
  // what is worth saying is how big it came out and how many pieces it is in.
  // Changing it is the editor's job.
  if (spec.kind === 'sketch') {
    const bounds = mixed ? null : sizeOfSketch(value)
    const outlines = value?.nodes?.length ?? 0
    const mm = (n) => Math.round(n * 10) / 10
    return (
      <div className="param">
        {/* No variable button here either: a whole drawing is not a number,
            and the dimensions inside it carry their own. */}
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
        </div>
        <div className="param-readout">
          {mixed
            ? 'Mixed'
            : bounds
              ? `${outlines === 1 ? '1 outline' : `${outlines} outlines`} · ${mm(bounds.width)} × ${mm(bounds.height)} mm`
              : 'empty'}
        </div>
        {onEdit && (
          <button className="param-edit" onClick={onEdit} disabled={mixed}>
            <DrawIcon size={16} stroke="currentColor" />
            Open the drawing
          </button>
        )}
      </div>
    )
  }

  if (spec.kind === 'text') {
    return (
      <div className="param">
        {/* Nor here. Variables exist to keep sizes agreeing with each other,
            and there is nothing for a word to agree with. */}
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
        </div>
        {/* Committed on blur and on Enter rather than on every keystroke: each
            commit rebuilds the solid and lands on the undo stack, and a word
            typed letter by letter would leave eight rebuilds and eight steps
            to undo. Escape puts back what was there and gives up focus. */}
        <input
          className="param-text"
          type="text"
          defaultValue={mixed ? '' : value}
          key={mixed ? 'mixed' : value}
          maxLength={spec.maxLength}
          placeholder={mixed ? 'Mixed' : spec.default}
          aria-label={spec.label}
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            else if (e.key === 'Escape') {
              e.currentTarget.value = mixed ? '' : value
              e.currentTarget.blur()
            }
            // The viewport listens for Delete and Ctrl+A on the window; without
            // this, backspacing a letter would delete the block being renamed.
            e.stopPropagation()
          }}
          onBlur={(e) => {
            const next = e.target.value
            if (next !== value) onCommit(next)
          }}
        />
      </div>
    )
  }

  if (spec.kind === 'bool') {
    return (
      <div className="param">
        <div className="param-top">
          <span className="param-name">{spec.label}</span>
          <button
            className={`param-toggle${value ? ' on' : ''}`}
            title={`${spec.label} — ${value ? 'on' : 'off'}`}
            aria-pressed={!!value}
            onClick={() => onCommit(!value)}
          >
            {value ? 'On' : 'Off'}
          </button>
          {menu}
        </div>
      </div>
    )
  }

  /**
   * A length gets a box to type in and no slider.
   *
   * A slider has to end somewhere, and wherever it ends becomes the answer to
   * "how big can this be" whether or not anybody meant it as one. The end was
   * 160 mm, which is smaller than the plate the blocks stand on. Counts and
   * angles keep theirs, because those really do have ends — a shape cannot
   * have two sides, and a turn past a whole one is the turn it started at.
   */
  return (
    <div className="param">
      <div className="param-top">
        <span className="param-name">{spec.label}</span>
        <NumField
          value={mixed ? null : value}
          step={spec.step}
          suffix={spec.unit}
          hint={spec.length ? `${spec.label} in ${spec.unit}` : `${spec.label} — ${spec.min} to ${spec.max}`}
          onCommit={onCommit}
        />
        {menu}
      </div>
      {!spec.length && (
        <input
          className="param-slider"
          type="range"
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={value}
          aria-label={spec.label}
          onChange={(e) => onPreview(Number(e.target.value))}
          onPointerDown={onBegin}
          onPointerUp={onRelease}
          onKeyUp={onRelease}
          onBlur={onRelease}
        />
      )}
    </div>
  )
}

const formatValue = (spec, value) => {
  if (spec.kind === 'text') return value
  if (spec.kind === 'bool') return value ? 'on' : 'off'
  if (spec.kind === 'choice') return spec.options.find((o) => o.value === value)?.label ?? value
  return round(value, 3)
}

/**
 * What this block is standing on, and whether it is holding on to it.
 *
 * One button, and it names what it will do: "Follow the pipe". Which pipe is
 * not a question the rail has to answer, because the yard is already
 * answering it — whenever anything is selected there is a line drawn to the
 * nearest other block with the gap written on it, and that is the block this
 * takes hold of. No target to pick, no mode to be in, nothing to aim at.
 *
 * Once it is following, the button is replaced by the name of what it
 * follows, in the same chip a parameter wears when it follows a variable,
 * because it is the same idea about places instead of numbers.
 *
 * The row is not there at all with nothing to follow and nothing being
 * followed. A block alone on the plate has no use for it.
 */
function FollowSection({ sel, objects }) {
  const followNearest = useScene((s) => s.followNearest)
  const stopFollowing = useScene((s) => s.stopFollowing)
  const setSelection = useScene((s) => s.setSelection)
  const selectedIds = useScene((s) => s.selectedIds)
  const dragging = useLive((s) => s.dragging)

  // Measured off the live meshes, so it is the block the yard's own gap line
  // is pointing at. Not while a drag is in flight: the meshes are moving and
  // the rail is re-rendering every frame, and the answer is about to change
  // anyway.
  const near = useMemo(
    () => (dragging ? null : nearestNeighbour(selectedIds, objects, meshes)),
    [dragging, selectedIds, objects]
  )

  const primary = sel[0]
  const held = primary.follows
  const all = held && sel.every((o) => o.follows?.to === held.to && o.follows?.spot === held.spot)
  const anchor = all && objects.find((o) => o.id === held.to)
  if (!anchor && !near) return null

  if (anchor) {
    const what = (SHAPE_LABEL[anchor.type] ?? 'block').toLowerCase()
    // The spot's own word for itself — "end", "top", "corner". Gone means the
    // shape has been changed until the place stopped existing, which is about
    // to let the block go the next time anything settles.
    const where = spotOf(anchor.type, anchor.params, held.spot)?.label
    return (
      <div className="prop-row">
        <div className="prop-label">FOLLOWS</div>
        <div className="follow-row">
          <button
            className="param-chip"
            onClick={() => setSelection([anchor.id])}
            title={`Stays put against the ${what}'s ${where ?? 'shape'} — press to pick the ${what}`}
          >
            {what}
            {where ? ` · ${where}` : ''}
          </button>
          <button
            className="prop-mini"
            onClick={stopFollowing}
            title={`Leave it where it is and stop following the ${what}`}
          >
            Stop
          </button>
        </div>
      </div>
    )
  }

  const what = (SHAPE_LABEL[near.type] ?? 'block').toLowerCase()
  return (
    <div className="prop-row">
      <div className="prop-label">FOLLOW</div>
      <div className="props-btns">
        <button
          className="props-btn"
          onClick={() => {
            const why = followNearest()
            if (why) toast(why, 'warn')
          }}
          title={`Keep it where it is against the ${what}, even when the ${what} changes shape`}
        >
          <FollowIcon size={20} stroke="#fff" />
          Follow the {what}
        </button>
      </div>
    </div>
  )
}

/**
 * The parameters of whatever is selected, as long as it's all one shape.
 * Mixed selections get a note instead — there is no sensible way to show a
 * gear's teeth and a sphere's rings in the same list.
 */
function ShapeSection({ sel }) {
  const stageParams = useScene((s) => s.stageParams)
  const setParams = useScene((s) => s.setParams)
  const commitParams = useScene((s) => s.commitParams)
  const resetParams = useScene((s) => s.resetParams)
  const variables = useScene((s) => s.variables)
  const promoteToVariable = useScene((s) => s.promoteToVariable)
  const editDrawing = useUI((s) => s.editDrawing)
  const bindParam = useScene((s) => s.bindParam)
  const unbindParam = useScene((s) => s.unbindParam)
  const snapshot = useRef(null)

  const def = getShapeDef(sel[0].type)
  const primary = sel[0]
  const label = def.label.toLowerCase()
  const ids = sel.map((o) => o.id)
  const byId = new Map(variables.map((v) => [v.id, v]))

  const fanOut = (key, value) => Object.fromEntries(sel.map((o) => [o.id, { [key]: value }]))

  const begin = () => {
    if (!snapshot.current) {
      snapshot.current = Object.fromEntries(
        sel.map((o) => [o.id, { params: o.params, position: o.position }])
      )
    }
  }
  const release = () => {
    if (!snapshot.current) return
    commitParams(snapshot.current, `shape ${label}`)
    snapshot.current = null
  }

  return (
    <div className="prop-row">
      <div className="prop-label prop-label-row">
        <span>{def.label.toUpperCase()}</span>
        <button
          className="prop-mini"
          onClick={resetParams}
          title={`Put this ${label} back to its starting numbers`}
        >
          <ResetIcon size={13} stroke="#8A93A5" />
          Reset
        </button>
      </div>

      {def.blurb && <div className="prop-hint prop-blurb">{def.blurb}</div>}

      <div className="param-list">
        {/* Only the parameters that mean something for the numbers this shape
            is holding — a pipe swept the whole way round has no ends to ask
            about. Read off the first block, the same one every other value in
            this list is read off. */}
        {shownParams(primary.type, primary.params).map((spec) => {
          // By value, not by reference: a drawing is an object, so two
          // blocks holding the same drawing would otherwise read as mixed.
          const mixed = sel.some((o) => !sameParamValue(o.params[spec.key], primary.params[spec.key]))
          // Only call it bound if the *whole* selection follows the same
          // variable; a half-linked selection reads as unlinked, and picking a
          // variable from the menu links all of it.
          const boundTo = primary.bindings?.[spec.key]
          const allBound = boundTo && sel.every((o) => o.bindings?.[spec.key] === boundTo)
          return (
            <ParamField
              key={spec.key}
              spec={spec}
              value={primary.params[spec.key]}
              mixed={mixed}
              variable={allBound ? byId.get(boundTo) : null}
              variables={variables}
              // Only with one block picked: which of three drawings the
              // board would open is not a question worth guessing at.
              onEdit={sel.length === 1 ? () => editDrawing(primary.id) : null}
              onPromote={(name) => promoteToVariable(ids, spec.key, name)}
              onBind={(id) => bindParam(ids, spec.key, id)}
              onUnbind={() => unbindParam(ids, spec.key)}
              onBegin={begin}
              onPreview={(value) => {
                begin()
                stageParams(fanOut(spec.key, value))
              }}
              onRelease={release}
              onCommit={(value) => {
                snapshot.current = null
                setParams(fanOut(spec.key, value), `shape ${label}`)
              }}
            />
          )
        })}
      </div>
    </div>
  )
}

/**
 * The one place a block is edited: what's picked, its color, its exact numbers
 * and the actions, in a single full-height rail. Everything that used to sit in
 * a bottom bar and a pop-over color sheet lives here, so the scene below the
 * canvas is never covered and there's only one place to look.
 *
 * Mid-drag it reads the live values, since the scene store deliberately doesn't
 * update until the drag ends.
 */
/**
 * `embedded` is the touch shell: the panel is the body of a bottom sheet that
 * already names what is selected and already has a way out, so it drops its
 * own header and its rounded card and simply fills what it is given. Nothing
 * else about it changes — the numbers, the swatches and the actions are the
 * same ones the desktop rail shows, because they are the same job.
 */
export default function PropertiesPanel({ embedded = false }) {
  const objects = useScene((s) => s.objects)
  const selectedIds = useScene((s) => s.selectedIds)
  const transformSelection = useScene((s) => s.transformSelection)
  const snapStep = useScene((s) => s.snapStep)
  const setColor = useScene((s) => s.setColor)
  const setHole = useScene((s) => s.setHole)
  const setLocked = useScene((s) => s.setLocked)
  const duplicate = useScene((s) => s.duplicate)
  const deleteSelection = useScene((s) => s.deleteSelection)
  const combine = useScene((s) => s.combine)
  const ungroup = useScene((s) => s.ungroup)
  const live = useLive((s) => s.live)
  const dragging = useLive((s) => s.dragging)

  const sel = objects.filter((o) => selectedIds.includes(o.id))

  const shell = `props${embedded ? ' embedded' : ''}`

  if (!sel.length) {
    return (
      <aside className={`${shell} resting`} aria-label="Block properties">
        <div className="props-empty">
          <div className="props-empty-art" aria-hidden="true">
            <i /><i /><i />
          </div>
          <p>Nothing selected</p>
          <span>Tap a block in the yard to color it, size it and move it.</span>
        </div>
      </aside>
    )
  }

  const multi = sel.length > 1
  const primary = sel[0]
  const grouped = sel.some((o) => o.parentGroupId)
  const allSame = (pick) => sel.every((o) => pick(o) === pick(primary))
  const oneShape = allSame((o) => o.type)
  // Mid-drag the store is stale by design; prefer what's actually on screen.
  const shownOf = (key) => (dragging && live ? live[key] : primary[key])

  const position = shownOf('position')
  const rotation = shownOf('rotation')
  const scale = shownOf('scale')

  const color = allSame((o) => o.color) ? primary.color : null
  // A mixed selection reads as neither, and picking either makes it all one.
  const isHole = allSame((o) => Boolean(o.hole)) ? Boolean(primary.hole) : null
  const isLocked = allSame((o) => Boolean(o.locked)) ? Boolean(primary.locked) : null
  // A hole cuts the moment it overlaps something; combining is what tidies the
  // ghost away afterwards. Worth saying, since nothing on screen suggests
  // there is a second step available.
  const looseHole = isHole !== false && sel.some((o) => o.hole && !o.parentGroupId)

  const centroid = [0, 1, 2].map(
    (i) => sel.reduce((sum, o) => sum + o.position[i], 0) / sel.length
  )

  /* Z is not the centre. A block's position is its centre, which is the right
     number for X and Y, but "how high is it" means how far its underside is
     off the plate — a block resting on the plate is at 0, not at half its
     height. So the height axis shows the underside, and typing into it moves
     the underside there. For several blocks it is the lowest underside of the
     lot, and typing moves them all by the same amount. */
  const UP = 1
  const undersideOf = (o, pos = o.position, rot = o.rotation, scl = o.scale) =>
    pos[UP] + bottomOf({ ...o, rotation: rot, scale: scl })
  const shownUnderside = multi
    ? Math.min(...sel.map((o) => undersideOf(o)))
    : undersideOf(primary, position, rotation, scale)

  /* Single selection edits the block directly. A multi-selection moves as a
     unit, so position is applied as a delta from the group's centre and the
     per-block turn and size are left to the gizmo. */
  const setPosition = (i, v) => {
    if (multi) {
      const delta = v - (i === UP ? shownUnderside : centroid[i])
      transformSelection(
        (o) => ({
          position: replaceAt(o.position, i, o.position[i] + delta),
          rotation: o.rotation,
          scale: o.scale,
        }),
        'move'
      )
    } else {
      const target = i === UP ? v - bottomOf(primary) : v
      transformSelection(
        (o) => ({ position: replaceAt(o.position, i, target), rotation: o.rotation, scale: o.scale }),
        'move'
      )
    }
  }

  const setRotation = (i, deg) =>
    transformSelection(
      (o) => ({ position: o.position, rotation: replaceAt(o.rotation, i, deg / DEG), scale: o.scale }),
      'turn'
    )

  // Typing a size goes the same way a corner drag does: into the shape's own
  // millimetres wherever the shape can hold it, so the two never disagree.
  const setScale = (i, v) => {
    const blocked = transformSelection(
      (o) => ({
        position: o.position,
        rotation: o.rotation,
        scale: replaceAt(o.scale, i, Math.max(SNAP.scale, v)),
      }),
      'resize'
    )
    if (blocked?.length) {
      toast(`${blocked.join(' and ')} follows a variable — change it in Variables`, 'warn')
    }
  }

  return (
    <aside className={shell} aria-label="Block properties">
      {!embedded && (
        <div className="props-head">
          {multi ? (
            <div className="sel-stack">
              {sel.slice(0, 3).map((o) => (
                <i key={o.id} style={{ background: o.color }} />
              ))}
            </div>
          ) : (
            <ColorDot color={primary.color} type={primary.type} size={28} />
          )}
          <div className="props-title">
            <div className="sel-name">
              {multi ? `${sel.length} blocks` : (SHAPE_LABEL[primary.type] ?? 'Block')}
            </div>
            <div className="sel-sub">
              {multi
                ? sel.slice(0, 3).map((o) => SHAPE_LABEL[o.type]?.toLowerCase()).join(' · ') +
                  (sel.length > 3 ? ' · …' : '')
                : '1 selected'}
            </div>
          </div>
        </div>
      )}

      <div className="props-body">
        {multi && (
          <div className="prop-row">
            <div className="prop-label">ARRANGE</div>
            <div className="props-btns">
              <button
                className="props-btn"
                onClick={combine}
                title="Join these blocks into one piece"
              >
                <CombineIcon size={20} stroke="#fff" />
                Combine
              </button>
              <button
                className="props-btn ghost"
                onClick={ungroup}
                disabled={!grouped}
                title={grouped ? 'Break this piece back into blocks' : 'Nothing here is joined together'}
              >
                <SplitIcon size={20} stroke={grouped ? '#C3CAD9' : '#8A93A5'} />
                Split apart
              </button>
            </div>
          </div>
        )}

        <FollowSection sel={sel} objects={objects} />

        <div className="prop-row">
          <div className="prop-label">SOLID OR HOLE</div>
          <div className="param-seg prop-seg" role="group" aria-label="Solid or hole">
            <button
              className={`param-seg-btn${isHole === false ? ' on' : ''}`}
              onClick={() => setHole(false)}
              aria-pressed={isHole === false}
              title="A normal block, made of something"
            >
              Solid
            </button>
            <button
              className={`param-seg-btn${isHole === true ? ' on' : ''}`}
              onClick={() => setHole(true)}
              aria-pressed={isHole === true}
              title="Cuts its shape out of whatever it's combined with"
            >
              Hole
            </button>
          </div>
          {looseHole && (
            <div className="prop-hint">
              A hole cuts nothing on its own. Push it into a block, pick both, and{' '}
              <strong>Combine</strong> — that takes its shape out of the block and puts the grey away.
            </div>
          )}
        </div>

        <div className="prop-row">
          <div className="prop-label">COLOR</div>
          <div className="color-grid">
            {PALETTE.map((c) => (
              <button
                key={c}
                className={`color-cell${color === c ? ' on' : ''}`}
                style={{ background: c }}
                onClick={() => setColor(c)}
                title={`Paint it ${COLOR_NAME[c] ?? c}`}
                aria-label={`Paint it ${COLOR_NAME[c] ?? c}`}
                aria-pressed={color === c}
              />
            ))}
          </div>
          {isHole === true ? (
            <div className="prop-hint">
              Holes are drawn grey and see-through — the colour comes back if you make it solid
              again.
            </div>
          ) : (
            !color && <div className="prop-hint">These blocks are different colors right now.</div>
          )}
        </div>

        {oneShape ? (
          <ShapeSection sel={sel} />
        ) : (
          <div className="prop-row">
            <div className="prop-label">SHAPE</div>
            <div className="prop-hint">
              These are different shapes, so there's no one set of numbers to show. Pick just one
              to change what it's made of.
            </div>
          </div>
        )}

        {/* Labelled the CAD way — Z is the one that goes up. `slot` is where
            that axis lives in the scene's own y-up triples, and `sign` flips
            the one that points the other way; see scene/axes. */}
        <Row title="POSITION (MM)">
          {AXES.map((a) => (
            <NumField
              key={a.label}
              label={a.label}
              step={snapStep}
              hint={
                a.slot === UP
                  ? `How far ${multi ? 'the lowest block' : 'its underside'} is above the plate — 0 is resting on it`
                  : `Move ${multi ? 'the group' : 'it'} along ${a.label} — arrow keys step by ${snapStep}`
              }
              value={
                a.slot === UP ? shownUnderside : (multi ? centroid[a.slot] : position[a.slot]) * a.sign
              }
              onCommit={(v) => setPosition(a.slot, v * a.sign)}
            />
          ))}
        </Row>

        <Row title="TURN">
          {AXES.map((a) => (
            <NumField
              key={a.label}
              label={a.label}
              step={angleStepFor(snapStep)}
              suffix="°"
              hint={
                multi
                  ? 'Pick a single block to type a turn in'
                  : `Turn it around ${a.label} — arrow keys step by ${angleStepFor(snapStep)}°`
              }
              value={
                multi && !allSame((o) => o.rotation[a.slot])
                  ? null
                  : rotation[a.slot] * DEG * a.sign
              }
              disabled={multi}
              onCommit={(v) => setRotation(a.slot, v * a.sign)}
            />
          ))}
        </Row>

        {/* What's left over after a resize has been written into the shape's
            own millimetres above — see shapes/resize. Most resizes leave
            nothing here and these read 1.00; a ball squashed on one axis has
            no radius that describes it, and that is what this row is for.
            Being a magnitude it takes the axis's slot but not its sign: a
            block stretched 2 deep is 2 deep whichever way the axis runs. */}
        <Row title="STRETCH (×)">
          {AXES.map((a) => (
            <NumField
              key={a.label}
              label={a.label}
              step={SNAP.scale}
              hint={
                multi
                  ? 'Pick a single block to type a stretch in'
                  : `Stretch along ${a.label} — the millimetres are up in ${
                      oneShape ? getShapeDef(primary.type).label.toUpperCase() : 'the shape'
                    }`
              }
              value={multi && !allSame((o) => o.scale[a.slot]) ? null : scale[a.slot]}
              disabled={multi}
              onCommit={(v) => setScale(a.slot, v)}
            />
          ))}
        </Row>

        {multi && (
          <p className="props-note">
            Turn and stretch are per block — pick a single block to type those in, or use the box
            handles to resize the whole group.
          </p>
        )}
      </div>

      <div className="props-foot">
        <button
          className={`props-act${isLocked ? ' on' : ''}`}
          onClick={() => setLocked(!isLocked)}
          aria-pressed={Boolean(isLocked)}
          title={isLocked ? 'Locked — press to free it' : 'Lock it where it is'}
        >
          <LockIcon size={20} stroke={isLocked ? '#FFC93D' : '#C3CAD9'} open={!isLocked} />
          {isLocked ? 'Locked' : 'Lock'}
        </button>
        <button className="props-act" onClick={duplicate} title="Make another one just like this">
          <CopyIcon size={20} stroke="#C3CAD9" />
          Copy
        </button>
        <button
          className="props-act danger"
          onClick={deleteSelection}
          title="Remove what's selected"
        >
          <TrashIcon size={20} stroke="#FF7A6B" />
          Delete
        </button>
      </div>
    </aside>
  )
}
