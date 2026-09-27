import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { useFrame, useThree } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import { bottomOf, useScene } from './sceneStore'
import { AXES, axisColor } from './axes'
import { meshes } from './meshRegistry'
import { nearestNeighbour } from './neighbour'
import { dragBus } from './dragBus'
import { beginDrag, endDrag, setLive, useLive } from './liveStore'
import { angleStepFor, SNAP, SNAP_DEFAULT } from '../constants'
import { SHAPE_LABEL } from '../shapes'
import { useUI } from '../state/ui'
import { AXIS_PARAMS, coupledMask, resizeToParams } from '../shapes/resize'
import { toast } from '../ui/Toast'
import {
  angleInPlane,
  distanceAlongLine,
  emptyFrame,
  frameFromMeshes,
  grabScale,
  perpendicularTo,
  snapTo,
  UNIT_Y,
  UNIT_Z,
} from './gizmoMath'

/**
 * Resize handles, in units of the box's half-extents.
 *
 * Every one of them sits on the *bottom* of the box and anchors to the far
 * side, so a block grows up and outward from the floor rather than sinking
 * through it, and only ever grows the way you pulled. `mask` says which axes
 * a handle is allowed to touch, and it is the whole difference between them:
 *
 *   sides    one axis. Pull the right face and only the width changes.
 *   corners  the two floor axes together, so the footprint keeps its shape.
 *            Deliberately *not* the height: grabbing a corner to make a block
 *            wider and finding it had grown taller too is the thing this
 *            mask exists to stop.
 *   top      the height, on its own.
 */
const SIDE_HANDLES = [
  { key: 's+x', handle: [1, -1, 0], anchor: [-1, -1, 0], mask: [1, 0, 0] },
  { key: 's-x', handle: [-1, -1, 0], anchor: [1, -1, 0], mask: [1, 0, 0] },
  { key: 's+z', handle: [0, -1, 1], anchor: [0, -1, -1], mask: [0, 0, 1] },
  { key: 's-z', handle: [0, -1, -1], anchor: [0, -1, 1], mask: [0, 0, 1] },
]

const CORNER_HANDLES = [
  { key: 'c++', handle: [1, -1, 1], anchor: [-1, -1, -1] },
  { key: 'c+-', handle: [1, -1, -1], anchor: [-1, -1, 1] },
  { key: 'c-+', handle: [-1, -1, 1], anchor: [1, -1, -1] },
  { key: 'c--', handle: [-1, -1, -1], anchor: [1, -1, 1] },
].map((h) => ({ ...h, mask: [1, 0, 1] }))

const HEIGHT_HANDLE = { key: 'top', handle: [0, 1, 0], anchor: [0, -1, 0], mask: [0, 1, 0] }

/**
 * Turn levers: a stick poking out of the box with a ball on the end, one per
 * axis. Swing the ball and the block turns about that axis.
 *
 * Each stick points along a direction perpendicular to the axis it turns, and
 * all three point different ways so they never overlap: the upright lever
 * reaches along +X, the across lever along +Z, the depth lever along -X.
 * `along` is which half-extent the stick has to clear before it starts.
 *
 * The colors come from `scene/axes` by internal slot, so a lever is the color
 * of the letter the properties rail and the view cube put on that same axis —
 * the upright one is Z, and blue, not three.js's green y.
 */
const TURN_HANDLES = [
  { key: 'turn-up', color: axisColor(1), axis: [0, 1, 0], rotation: [0, 0, -Math.PI / 2], along: 'x' },
  { key: 'turn-across', color: axisColor(0), axis: [1, 0, 0], rotation: [Math.PI / 2, 0, 0], along: 'z' },
  { key: 'turn-depth', color: axisColor(2), axis: [0, 0, 1], rotation: [0, 0, Math.PI / 2], along: 'x' },
].map((h) => ({ ...h, slot: h.axis.indexOf(1) }))

/**
 * The four edges of the box running along each internal axis, as signs of the
 * box's half-extents. A dimension is written beside whichever of the four is
 * nearest the camera, so the number is never round the back.
 */
const EDGES_ALONG = {
  0: [[0, -1, -1], [0, -1, 1], [0, 1, -1], [0, 1, 1]],
  1: [[-1, 0, -1], [-1, 0, 1], [1, 0, -1], [1, 0, 1]],
  2: [[-1, -1, 0], [-1, 1, 0], [1, -1, 0], [1, 1, 0]],
}

/** The box's own axes, as directions, indexed by internal slot. */
const AXIS_DIRS = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
]

const axisOf = (slot) => AXES.find((a) => a.slot === slot)
const AXIS_KEYS = ['x', 'y', 'z']
/** A resize that touches one axis, before the shape has its say. */
const AXIS_MASKS = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/**
 * Always one decimal, so the label keeps its width. A number alternating
 * between "56" and "55.5" reflows the chip under it on every other frame,
 * which reads as a twitch even when the value is behaving.
 */
const fixed1 = (v) => v.toFixed(1)

/**
 * How quickly the shown number catches up with the real one, in seconds.
 *
 * The readout used to be written straight from the live geometry, sixty times
 * a second. Snapping meant it stepped half a millimetre at a time and, dragged
 * at any speed, several steps a second — which flickers rather than reads. It
 * is eased instead: it always moves toward the truth, never away, and settles
 * on it within a couple of frames of the pointer stopping, so what is on
 * screen when you let go is exact.
 */
const EASE_SECONDS = 0.07
// Close enough to be the number rather than approaching it.
const EASE_SETTLED = 0.02

const MIN_SCALE = 0.1
const MAX_SCALE = 40

/**
 * Hold a scale between the limits without losing which way it faces.
 *
 * A mirrored block carries a negative number in its scale — that is what a
 * reflection is — and clamping it against a positive floor would read −1.5 as
 * far below the minimum and pull it up to 0.1: the flip lost and the block
 * collapsed to a tenth of its size, from one drag of a resize handle. The
 * limits are about how big, so they belong on the size and not on the sign.
 */
const clampScale = (value) =>
  (value < 0 ? -1 : 1) * THREE.MathUtils.clamp(Math.abs(value), MIN_SCALE, MAX_SCALE)
const READOUT_MS = 90
// Handles hold this size on screen regardless of how far away the block is.
// Kept small: zoomed out, a scene is mostly gizmo otherwise.
/**
 * How much every handle is taken in by, over and above whatever it was.
 *
 * `grabScale` carries the same number for the things you grab; this is for the
 * few that are drawn rather than grabbed — the lift cone and the turn levers —
 * which would be trimmed twice if they went through it.
 */
const GIZMO_TRIM = 0.7

/**
 * The lift cone's own scale, in place of `GIZMO_TRIM`. See where it is used
 * for why this one handle is the exception.
 */
const LIFT_SIZE = 1.0

const HANDLE_SCREEN = 0.017

/**
 * How much a resize handle grows under the cursor.
 *
 * Small on purpose. A handle that jumps when the pointer crosses it draws the
 * eye away from the block, and there are nine of them close enough together
 * that nine things flinching in turn is worse than none. This is enough to
 * say "this one" and not enough to notice as movement — the *change* is the
 * signal, not the size. A drag takes it to 1.45, which is a different
 * statement: that one is "you have hold of this".
 */
const HANDLE_HOVER = 1.15

/**
 * Handles are sized for a finger only where a finger is what's pointing.
 *
 * A fingertip covers a good deal more screen than a cursor does, so on a
 * tablet the grips have to stay chunky to be hittable at all. With a mouse
 * that same bulk is just a blot sitting over the block being built, and the
 * pointer can hit something far daintier. `pointer: coarse` asks about the
 * primary input rather than whether a touch API happens to exist, so a laptop
 * with a touchscreen but a mouse in hand reads as fine, which is right.
 *
 * The list is read live each frame rather than latched at load, so a convertible
 * folded into a tablet — or a mouse unplugged — resizes the grips on the spot.
 */

/**
 * How close to the plate a block has to get before the plate takes it, in
 * millimetres.
 *
 * Lower something toward the floor and within this band it seats itself flat
 * rather than hovering a fraction above or sinking a fraction below — a thing
 * you can see at a glance but not place by hand, and a gap that would print
 * or not print depending on which side of nothing it landed on. Wider than
 * the snap grid on purpose: the grid makes 0 reachable, this makes it easy.
 *
 * It settles the block when the drag ends, never while it is in flight. Pulling
 * at it every frame turned the last few millimetres of a lift into a fight —
 * the block snapping flat, being dragged off again, snapping back. A turn and a
 * resize do not use this at all: they only stop a block sinking below the
 * plate, since neither is a move and neither should quietly become one.
 *
 * The plate snap can be switched off on its own in the snap menu, separately
 * from the grid.
 *
 * It is two grid squares, whatever the grid is set to, rather than a number of
 * its own. A fixed 5 mm was the coarse move grid, and stopped making sense the
 * moment that stopped being the grid anybody works at: at the 0.5 mm default
 * the plate was reaching ten squares up for a block and taking it from a
 * height nobody would call close. Tying it to the step means how close you
 * have to get is asked in the same units as how finely you are working —
 * somebody at 0.1 mm is placing things to a tenth and wants the plate to keep
 * its hands to itself, somebody at 5 mm is roughing out and does not.
 *
 *   0.1 mm grid -> 0.2 mm      1 mm grid -> 2 mm
 *   0.5 mm grid -> 1 mm        5 mm grid -> 10 mm
 *
 * With grid snapping off there is no step to be a proportion of, and no plate
 * snap either: the caller tests for that before it gets here.
 *
 * Only for dragging. A number typed into the rail or onto the box is somebody
 * saying exactly what they want, and is left exactly there. It catches a turn
 * as well as a lift — see the rotate branch of the drag handler.
 */
const floorGrab = (step) => step * 2

// How often the "can I actually reach this handle" test runs. Every frame
// would be wasted work: it only changes when the camera or the block moves.
const OCCLUDE_MS = 70

/**
 * The cursor over a turn lever's ball.
 *
 * CSS has no rotate cursor — `grab` is the nearest stock answer and it means
 * "pick this up and move it", which is the one thing the ball does not do. So
 * it is drawn: a circular arrow, white with a dark outline so it reads on the
 * plate and on a pale block alike, hot-spot in the middle. `grab` stays on the
 * end of the list for anything that will not take a URL cursor.
 *
 * Inlined as a data URI rather than a file, because a cursor that arrives one
 * network round-trip after the pointer does is a cursor that flickers.
 */
const ROTATE_CURSOR_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">` +
    `<g fill="none" stroke="#0B0D11" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M21.4 10.2A8.4 8.4 0 1 0 22.4 14"/><path d="M22.4 6.6v4.2h-4.2"/></g>` +
    `<g fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M21.4 10.2A8.4 8.4 0 1 0 22.4 14"/><path d="M22.4 6.6v4.2h-4.2"/></g>` +
    `</svg>`
)
const ROTATE_CURSOR = `url("data:image/svg+xml,${ROTATE_CURSOR_SVG}") 14 14, grab`

const euler = new THREE.Euler()
const mat = new THREE.Matrix4()
const quat = new THREE.Quaternion()
const vec = new THREE.Vector3()
const vec2 = new THREE.Vector3()
const reachPoint = new THREE.Vector3()
const reachDir = new THREE.Vector3()
const tagPoint = new THREE.Vector3()
const tagOut = new THREE.Vector3()

/**
 * The selection's bounding box, and every way to transform it.
 *
 * There are no tool modes: the corner handles resize, the top handle sets
 * height, the cone lifts, the round knob to one side turns it, and dragging
 * the block itself slides it across the floor. Which handle you grab is the
 * operation.
 *
 * Turning is always about world Y — the "spin it round" a kid expects. Tilting
 * on X or Z is typed into the properties panel, which keeps one knob on screen
 * instead of three rings.
 *
 * As with the rest of the scene, a drag mutates the meshes directly and the
 * store is written once at the end — that single write is also the undo entry.
 */
export default function BoxGizmo() {
  const selectedIds = useScene((s) => s.selectedIds)
  const snapEnabled = useScene((s) => s.snapEnabled)
  const snapStep = useScene((s) => s.snapStep)
  const freeMove = useScene((s) => s.freeMove)
  const stageTransform = useScene((s) => s.stageTransform)
  const commitTransform = useScene((s) => s.commitTransform)

  const { camera, gl, controls } = useThree()
  const raycaster = useMemo(() => new THREE.Raycaster(), [])
  const ndc = useMemo(() => new THREE.Vector2(), [])

  /**
   * The turning dial: a circle plus radial ticks every 15 degrees, with a
   * longer mark each quarter turn, so how far the block has swung is readable
   * at a glance. A scale to read the turn against rather than a picture of
   * the snap, which is finer than this and set from the snap switch.
   *
   * Drawn as lines rather than a torus so it stays a constant hairline: a
   * torus tube scales with the ring, which would be invisible around a small
   * block and a fat doughnut around a big one.
   */
  const dialGeometry = useMemo(() => {
    const points = []
    const ring = 96
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2
      const b = ((i + 1) / ring) * Math.PI * 2
      points.push(Math.cos(a), Math.sin(a), 0, Math.cos(b), Math.sin(b), 0)
    }
    const steps = 24
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2
      const c = Math.cos(a)
      const s2 = Math.sin(a)
      const inner = i % 6 === 0 ? 0.82 : 0.91
      points.push(c * inner, s2 * inner, 0, c, s2, 0)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    return g
  }, [])

  // Mounting the readout needs React; keeping its text current must not, or
  // it would re-render the whole gizmo sixty times a second. So the labels go
  // up once when a drag starts and are written to by hand each frame.
  const dragging = useLive((s) => s.dragging)
  const tagGroups = useRef({})
  const tagDivs = useRef({})
  const eased = useRef({})
  // Which of the four edges along each axis the label is sitting on. Kept
  // across frames so it can be held steady; see `beside` below.
  const edgeChoice = useRef({})
  // The box's size along each axis as of the last frame, so a typed number
  // has something to be measured against.
  const liveSize = useRef([0, 0, 0])
  const lockedRef = useRef(false)
  const [editing, setEditing] = useState(null)

  /**
   * The variable driving each axis, by name, or '' where nothing does.
   *
   * Returned as one string and split, rather than as an array: a selector
   * that builds a new array every call never compares equal, and would
   * re-render the gizmo on every store change.
   */
  const boundKey = useScene((s) => {
    if (s.selectedIds.length !== 1) return '||'
    const o = s.objects.find((x) => x.id === s.selectedIds[0])
    const map = o && AXIS_PARAMS[o.type]
    if (!map || !o.bindings) return '||'
    return AXIS_KEYS.map((axis) => {
      const key = (map[axis] ?? []).find((k) => o.bindings[k])
      const variable = key && s.variables.find((v) => v.id === o.bindings[key])
      return variable ? `${variable.name}\u0000${variable.id}` : ''
    }).join('|')
  })
  const bound = useMemo(
    () => boundKey.split('|').map((part) => {
      const [name = '', id = ''] = part.split('\u0000')
      return { name, id }
    }),
    [boundKey]
  )
  const boundNames = useMemo(() => bound.map((b) => b.name), [bound])

  /**
   * The dial left standing after a turn.
   *
   * It used to vanish on mouse-up, which made the angle impossible to work at:
   * the one thing that says how far round the block is went away at exactly
   * the moment you wanted to look at it, and there was no way to take another
   * bite at the same turn against the same scale. It stays now, holding the
   * axis, colour and radius of the turn that drew it, until something says it
   * is out of date: a different turn replaces it, any other handle puts it
   * away, and changing what is selected clears it — a dial around a block you
   * are no longer holding is measuring nothing.
   */
  /**
   * The block whose words are being typed, if any.
   *
   * Its own state rather than another value of `editing`, because `editing` is
   * cleared whenever the selection changes — and opening this involves pressing
   * a block, which changes the selection. Sharing the flag meant the box was
   * shut in the same breath it was opened.
   */
  const [wordsOpen, setWordsOpen] = useState(null)
  /**
   * The room between what is being moved and the nearest thing it is not.
   *
   * Measured every frame for as long as anything is picked, rather than only
   * while the pointer is down. A drag is not the only way a block moves: the
   * arrow keys walk it across the plate, undo puts it back, a variable can
   * shift it from the other side of the app — and a clearance that only knew
   * about dragging sat there showing the distance from somewhere the block no
   * longer was.
   */
  const nearGap = useRef(null)

  /**
   * The canvas cursor while a turn lever is under the pointer.
   *
   * Written straight onto the canvas element rather than held in state: it
   * changes on every pointer crossing, and a re-render of the whole gizmo tree
   * to change a cursor is the one thing this file is careful not to do. The
   * ref is what remembers we own it, so it is only ever put back if we set it.
   */
  const cursorOwned = useRef(false)
  const setTurnCursor = useCallback(
    (on) => {
      const el = gl?.domElement
      if (!el) return
      if (on) {
        el.style.cursor = ROTATE_CURSOR
        cursorOwned.current = true
      } else if (cursorOwned.current) {
        el.style.cursor = ''
        cursorOwned.current = false
      }
    },
    [gl]
  )
  // A selection cleared, or the gizmo unmounted, with the pointer still over a
  // ball: nothing is left to fire pointerout, so the cursor would stick.
  useEffect(() => () => setTurnCursor(false), [setTurnCursor])

  const heldDial = useRef(null)
  // The lever the pointer is over, if any. A hover shows the dial so you can
  // see what you are about to turn about; moving off puts it away again,
  // unless a turn was actually made, in which case `heldDial` keeps it up.
  const hoverDial = useRef(null)
  /**
   * The resize handle the cursor is over, if any.
   *
   * A ref rather than state: it is read by the frame loop, which runs sixty
   * times a second and already owns every handle's size, colour and opacity.
   * Pushing a hover through React would re-render the whole block tree to
   * change one number that the loop is about to write anyway — the same
   * reason the drag itself bypasses React.
   */
  const hoverHandle = useRef(null)
  /** The turn currently on show, so typing starts from the number being read. */
  const liveTurn = useRef(0)
  // The ref is what the frame loop reads; the state is what mounts the readout
  // and lets it be typed into. `hold` keeps the two saying the same thing.
  const [heldTurn, setHeldTurn] = useState(null)
  const hold = useCallback((turn) => {
    heldDial.current = turn
    setHeldTurn(turn)
  }, [])

  // A different block is a different box; let its labels find their own edges,
  // and never leave an editor open over a block that is no longer there.
  useEffect(() => {
    edgeChoice.current = {}
    setEditing(null)
    hold(null)
    // The words box survives the selection being re-stamped with the same
    // block — which is what a double press does — and closes only when its
    // block is genuinely no longer picked.
    setWordsOpen((open) => (open && selectedIds.includes(open) ? open : null))
  }, [selectedIds, hold])

  /**
   * Type a size straight onto the box.
   *
   * Goes the same way the rail's own numbers go — the shape's parameters via
   * `setParams` — rather than through a scale multiplier, so a typed height
   * keeps the block's underside on the plate exactly as typing it in the rail
   * does. The shape decides what one axis really means: ask a tube for a
   * wider X and it is the radius that changes, both ways at once.
   */
  const applyDim = useCallback((slot, typed) => {
    setEditing(null)
    const target = Number(typed)
    const from = liveSize.current[slot]
    if (!Number.isFinite(target) || target <= 0 || !(from > 0)) return
    if (Math.abs(target - from) < 1e-6) return

    const sel = useScene.getState().selectedObjects()
    if (sel.length !== 1) return
    const object = sel[0]
    const ratio = target / from
    const mask = coupledMask(object.type, AXIS_MASKS[slot])
    const resize = resizeToParams(object, mask.map((on) => (on ? ratio : 1)))

    if (resize?.blocked) {
      return toast(`${resize.blocked} follows a variable — change it in Variables`, 'warn')
    }
    if (!resize?.params) {
      const what = (SHAPE_LABEL[object.type] ?? 'shape').toLowerCase()
      return toast(`A ${what} has no single number for that side`, 'warn')
    }
    useScene.getState().setParams({ [object.id]: resize.params }, 'resize')
  }, [])

  /**
   * Type a turn straight onto the dial, the same way a side is typed onto the
   * box. The number shown is the rail's — the axis as the properties panel
   * names it, with its sign — so what is typed back is read the same way
   * round, and the whole turn is replaced rather than added to.
   */
  const applyTurn = useCallback(
    (typed) => {
      setEditing(null)
      const held = heldDial.current
      const named = held && axisOf(held.slot)
      const f = frame.current
      if (!named || !f) return
      const deg = Number(typed)
      if (!Number.isFinite(deg)) return

      const sel = useScene.getState().selectedObjects()
      if (!sel.length) return

      // Turn the whole selection about its own middle, which is exactly what
      // swinging the lever does. Restricting this to one block made it useless
      // on every example: a build that has been combined selects as a group,
      // so the only thing you could ever type a turn into was a block you had
      // just placed yourself.
      const lead = sel[0]
      const shown = THREE.MathUtils.radToDeg(lead.rotation[held.slot]) * named.sign
      const delta = THREE.MathUtils.degToRad(deg - shown) * named.sign
      if (Math.abs(delta) < 1e-9) return

      const axis = new THREE.Vector3(...held.axis).applyQuaternion(f.quat).normalize()
      const dq = new THREE.Quaternion().setFromAxisAngle(axis, delta)
      const before = {}
      const patches = sel.map((o) => {
        before[o.id] = { position: [...o.position], rotation: [...o.rotation], scale: [...o.scale] }
        const position = new THREE.Vector3(...o.position)
          .sub(f.center)
          .applyQuaternion(dq)
          .add(f.center)
        const turned = new THREE.Quaternion()
          .copy(dq)
          .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rotation)))
        const e = new THREE.Euler().setFromQuaternion(turned)
        return { id: o.id, position: position.toArray(), rotation: [e.x, e.y, e.z], scale: [...o.scale] }
      })

      stageTransform(patches)
      commitTransform(before, 'turn')
    },
    [commitTransform, stageTransform]
  )

  /**
   * Type the clearance you want and let the block go and find it.
   *
   * The measurement came back with the way out as well as the distance, so
   * honouring a typed number is a move of exactly the shortfall along it. The
   * whole selection travels, because the gap was measured from all of it as
   * one box — moving only the first block would open the gap it names and
   * close another one behind it.
   */
  const applyGap = useCallback(
    (typed) => {
      setEditing(null)
      const near = nearGap.current
      const want = Number(typed)
      if (!near || !Number.isFinite(want) || want < 0) return
      const delta = want - near.gap
      if (Math.abs(delta) < 1e-6) return

      const sel = useScene.getState().selectedObjects()
      if (!sel.length) return
      const before = {}
      const patches = sel.map((o) => {
        before[o.id] = { position: [...o.position], rotation: [...o.rotation], scale: [...o.scale] }
        return {
          id: o.id,
          position: [
            o.position[0] + near.direction[0] * delta,
            o.position[1] + near.direction[1] * delta,
            o.position[2] + near.direction[2] * delta,
          ],
          rotation: [...o.rotation],
          scale: [...o.scale],
        }
      })
      stageTransform(patches)
      commitTransform(before, 'move')
    },
    [commitTransform, stageTransform]
  )

  /** The one segment the clearance line is drawn with, rewritten each frame. */
  const gapLine = useRef()
  const gapGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3))
    return g
  }, [])

  const reachRay = useMemo(() => new THREE.Raycaster(), [])
  const occludeAt = useRef(0)

  const frame = useRef(emptyFrame())
  const boxGroup = useRef() // turns with the block
  const flatGroup = useRef() // stays world-aligned: turn ring and lift cone
  const handles = useRef({})
  const drag = useRef(null)
  const lastReadout = useRef(0)

  // The step to snap to, in millimetres, or 0 for none.
  const snapRef = useRef(SNAP_DEFAULT)
  snapRef.current = snapEnabled && !freeMove ? snapStep : 0

  const multi = selectedIds.length > 1

  /**
   * Is anything picked locked?
   *
   * If so the handles stand down altogether rather than moving only the free
   * blocks: the box is drawn around the whole selection, so handles that moved
   * some of what they enclose and not the rest would be lying about their own
   * reach. The outline and the measurements stay — a locked block is still
   * worth looking at and lining up against — and a quiet chip says why there
   * is nothing to take hold of.
   */
  const locked = useScene((s) => {
    const picked = new Set(s.selectedIds)
    return s.objects.some((o) => picked.has(o.id) && o.locked)
  })
  // The frame loop runs outside React's render, so it reads the flag from a
  // ref rather than closing over a value that may be a frame out of date.
  lockedRef.current = locked
  // Locking is a decision, not a camera move: it has to show on the next frame
  // rather than whenever the visibility pass next comes round.
  useEffect(() => {
    occludeAt.current = 0
    if (locked) {
      hoverDial.current = null
      hoverHandle.current = null
      hold(null)
    }
  }, [locked, hold])

  // The shape of the one block picked, if it is one block. Which handles are
  // worth drawing depends on what its shape can tell apart.
  const soleType = useScene((s) =>
    s.selectedIds.length === 1
      ? (s.objects.find((o) => o.id === s.selectedIds[0])?.type ?? null)
      : null
  )

  /**
   * Only the handles that do different things.
   *
   * A handle can only pull what the shape can say, and a round shape says
   * very little: every axis of a ball is its radius, so all nine handles
   * scale it uniformly and eight of them are a promise of control that isn't
   * there. A tube is between the two — its width and depth are one number, so
   * the sides repeat the corners, but its height is its own.
   *
   * The corners always stay: they give a growth direction on each side of the
   * footprint, which is real even when the size they set is the same. A side
   * or the top is drawn only when it reaches something the corners can't. So
   * a cube keeps all nine, a tube keeps four corners and the top, and a ball
   * keeps four corners.
   */
  const scaleHandles = useMemo(() => {
    const all = [...CORNER_HANDLES, ...SIDE_HANDLES, HEIGHT_HANDLE]
    if (!soleType) return all // several blocks: no one shape to reason about
    const reach = (h) => coupledMask(soleType, h.mask).join('')
    const corners = reach(CORNER_HANDLES[0])
    return all.filter((h) => CORNER_HANDLES.includes(h) || reach(h) !== corners)
  }, [soleType])

  /* ------------------------------------------------------------- input -- */

  const rayAt = useCallback(
    (event) => {
      const rect = gl.domElement.getBoundingClientRect()
      ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
      )
      raycaster.setFromCamera(ndc, camera)
      return raycaster.ray
    },
    [camera, gl, ndc, raycaster]
  )

  /** Push a transform straight onto the live mesh — no React in the loop. */
  const paint = (id, position, rotation, scale) => {
    const mesh = meshes.get(id)
    if (!mesh) return
    mesh.position.set(position.x, position.y, position.z)
    if (rotation) mesh.rotation.set(rotation.x, rotation.y, rotation.z)
    if (scale) mesh.scale.set(scale.x, scale.y, scale.z)
  }

  const begin = (kind, extra, event) => {
    const selected = useScene.getState().selectedObjects()
    if (!selected.length) return
    // The handles are already hidden when anything is locked; this is the
    // belt to that pair of braces, for a pointer that was already down when
    // the lock went on.
    if (selected.some((o) => o.locked)) return
    /*
     * Whatever follows what was picked up comes along for the ride.
     *
     * A cap that follows the end of a pipe would otherwise stand still for
     * the whole drag and land in place only when the pipe did, which reads as
     * the link being broken rather than as the store catching up — and the
     * store really does catch up, since a drag deliberately does not write to
     * it until it ends.
     *
     * Not on a resize. A follower keeps its own size, so it cannot be scaled
     * about the box's anchor along with everything else; what it does when
     * the block it follows changes shape is settle onto wherever the spot has
     * moved to, which `commitTransform` has it do the moment the drag lands.
     */
    const carried = kind === 'scale' ? [] : useScene.getState().carriedBySelection()
    // Whatever is about to happen, the dial standing there is about to be
    // either out of date or beside the point. `startTurn` claims it back.
    hold(null)
    if (controls) controls.enabled = false // stop OrbitControls stealing the gesture
    drag.current = {
      kind,
      ...extra,
      // The blocks somebody is actually moving, as against the ones that were
      // brought along. Only the first count as moved by hand, so a carried
      // follower settles back onto its spot rather than rewriting where it
      // stands against it — see `scene/follow`.
      keep: new Set(selected.map((o) => o.id)),
      // A hole cuts what it overlaps, and the cut is worked out from the store
      // — which a drag deliberately doesn't write. With a hole anywhere in the
      // yard the drag stages itself a few times a second as well, so the cube
      // is seen to open up while the tube is still moving rather than only
      // once it lands.
      liveCut: useScene.getState().objects.some((o) => o.hole),
      items: [...selected, ...carried].map((o) => ({
        id: o.id,
        // The store object itself, for `bottomOf`: a turn has to ask the shape
        // where its lowest corner has swung to, which needs type and params.
        object: o,
        position: new THREE.Vector3(...o.position),
        quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rotation)),
        scale: new THREE.Vector3(...o.scale),
        before: { position: [...o.position], rotation: [...o.rotation], scale: [...o.scale] },
      })),
    }
    lastReadout.current = 0
    eased.current = {}
    beginDrag()
    event?.stopPropagation?.()
  }

  /* -------------------------------------------------------- drag starts -- */

  const startBodyMove = useCallback(
    (nativeEvent) => {
      // Read the centre straight from the store: the click may have *just*
      // changed the selection, so the drawn frame is a render behind.
      const selected = useScene.getState().selectedObjects()
      if (!selected.length) return
      const center = new THREE.Vector3()
      for (const o of selected) center.add(vec.set(...o.position))
      center.divideScalar(selected.length)

      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(UNIT_Y, center)
      const grab = new THREE.Vector3()
      if (!rayAt(nativeEvent).intersectPlane(plane, grab)) return
      begin('move-xz', { plane, grab }, null)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rayAt, controls]
  )

  /**
   * Type new words onto a block, from a double click on the plate.
   *
   * The same idea as typing a size onto the box: the thing being changed is
   * under the pointer, so the box to change it in belongs there too rather
   * than over in the rail.
   */
  const applyWords = useCallback((typed, id) => {
    setWordsOpen(null)
    const o = id && useScene.getState().objects.find((x) => x.id === id)
    if (!o) return
    const next = String(typed ?? '')
    if (next === o.params.text) return
    useScene.getState().setParams({ [o.id]: { ...o.params, text: next } }, 'words')
  }, [])

  useEffect(() => {
    dragBus.startBodyMove = startBodyMove
    dragBus.editWords = (id) => {
      // Deliberately does not select: the first of the two presses already
      // did. Selecting again would hand `selectedIds` a new array, and the
      // effect watching it closes any open editor — so the box would be shut
      // in the same breath it was opened.
      setWordsOpen(id)
    }
    return () => {
      dragBus.startBodyMove = null
      dragBus.editWords = null
    }
  }, [startBodyMove])

  const startLift = (event) => {
    const f = frame.current
    // A vertical plane facing the camera, so up/down tracks the pointer.
    camera.getWorldDirection(vec)
    vec.y = 0
    if (vec.lengthSq() < 1e-6) vec.set(0, 0, 1)
    vec.normalize()
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(vec, f.center)
    const grab = new THREE.Vector3()
    if (!event.ray.intersectPlane(plane, grab)) return
    // Where the lowest underside in the selection is now, and the lead's own
    // height, so a lift can be measured and seated by what is actually
    // closest to the plate rather than by whichever block happens to be first.
    const selected = useScene.getState().selectedObjects()
    const seat = selected.length
      ? Math.min(...selected.map((o) => o.position[1] + bottomOf(o)))
      : 0
    begin(
      'move-y',
      { plane, grab, handle: 'lift', seat, leadY: selected[0]?.position[1] ?? 0 },
      event
    )
  }

  const startScale = (def, event) => {
    const f = frame.current
    const local = (signs) =>
      new THREE.Vector3(signs[0] * f.half.x, signs[1] * f.half.y, signs[2] * f.half.z)

    // A handle may only pull what the shape can say. One block: widen the
    // mask to the axes its shape ties together, so a side pull on a tube
    // grows the radius — x and z at once, on screen, as it happens — and the
    // bake lands in the radius rather than in a stretch. Several blocks: the
    // frame is world-aligned and the shapes differ, so the mask stays as
    // drawn and each block bakes what it can.
    const selected = useScene.getState().selectedObjects()
    const mask = selected.length === 1 ? coupledMask(selected[0].type, def.mask) : def.mask

    const anchor = local(def.anchor).applyQuaternion(f.quat).add(f.center)
    const handleWorld = local(def.handle).applyQuaternion(f.quat).add(f.center)

    const dir = handleWorld.clone().sub(anchor)
    const length = dir.length()
    if (length < 1e-5) return
    dir.divideScalar(length)

    const grabT = distanceAlongLine(event.ray, anchor, dir)
    if (grabT === null) return

    // The box's full extent along each axis, so the drag can snap the size in
    // millimetres rather than the multiplier in quarters. `primary` is the
    // masked axis the snapping follows: the longest one, since that is the
    // dimension the handle most visibly controls, and for a corner the other
    // axis rides along with it to keep the footprint's shape.
    const extent = [f.half.x * 2, f.half.y * 2, f.half.z * 2]
    let primary = -1
    for (let i = 0; i < 3; i++) {
      if (mask[i] && extent[i] > 1e-6 && (primary < 0 || extent[i] > extent[primary])) primary = i
    }

    begin(
      'scale',
      { anchor, dir, length, grabT, extent, primary, mask, quat: f.quat.clone(), handle: def.key },
      event
    )
  }

  const startTurn = (def, event) => {
    const f = frame.current
    const axis = new THREE.Vector3(...def.axis).applyQuaternion(f.quat).normalize()
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axis, f.center)
    const hit = new THREE.Vector3()
    if (!event.ray.intersectPlane(plane, hit)) return

    // Stand the dial up in the plane of rotation and leave it there. It is
    // deliberately world-fixed, not parented to the box: the lever has to be
    // seen travelling around it, and a dial that turned with the block would
    // sit still relative to the lever and show nothing at all.
    const dial = handles.current.dial
    const k = camera.position.distanceTo(f.center) * HANDLE_SCREEN
    const radius = (def.along === 'z' ? f.half.z : f.half.x) + k * 4
    if (dial) {
      dial.quaternion.setFromUnitVectors(UNIT_Z, axis)
      for (const child of dial.children) child.material.color.set(def.color)
    }

    const u = perpendicularTo(axis)
    const v = new THREE.Vector3().crossVectors(axis, u)
    begin(
      'rotate',
      {
        axis,
        plane,
        u,
        v,
        center: f.center.clone(),
        startAngle: angleInPlane(hit, f.center, u, v),
        dialRadius: radius,
        handle: def.key,
        slot: def.slot,
        angleStep: THREE.MathUtils.degToRad(angleStepFor(useScene.getState().snapStep)),
      },
      event
    )
    // Set after `begin`, which clears it: this is the turn whose dial stays.
    hold({ radius, slot: def.slot, axis: def.axis, color: def.color, along: def.along })
  }

  /* ---------------------------------------------------------- drag move -- */

  useEffect(() => {
    const onMove = (event) => {
      const d = drag.current
      if (!d) return
      const ray = rayAt(event)
      const snap = snapRef.current

      if (d.kind === 'move-xz' || d.kind === 'move-y') {
        if (!ray.intersectPlane(d.plane, vec)) return
        const delta = vec2.copy(vec).sub(d.grab)
        if (d.kind === 'move-xz') delta.y = 0
        else delta.x = delta.z = 0
        if (snap) {
          // Snap where the block *lands*, not how far it moved: snapping the
          // distance keeps a block that is off the grid off it for good,
          // which mattered little while everything started on the same 5 mm
          // and matters a lot now the grid can be changed under it. The
          // first block sets the destination and the rest ride along
          // unchanged, so a selection stays rigid. Across the floor it is
          // the centre that lands on the grid, the way blocks are placed;
          // vertically it is the underside, the way the rail reports Z.
          const lead = d.items[0]
          if (d.kind === 'move-xz') {
            delta.set(
              snapTo(lead.position.x + delta.x, snap) - lead.position.x,
              0,
              snapTo(lead.position.z + delta.z, snap) - lead.position.z
            )
          } else {
            delta.set(0, snapTo(d.seat + delta.y, snap) - d.seat, 0)
          }

          // Within a few millimetres of the plate, on the way *down*, the
          // plate wins: a block lowered onto it sits flat rather than near it.
          //
          // On the way up it lets go. Catching in both directions made it a
          // magnet rather than a landing: a block on the plate could not be
          // lifted to two millimetres at all, because every frame of the drag
          // pulled it back to nothing until the pointer had gone past the whole
          // band, and then it jumped. Which way the block is being taken is the
          // difference between helping it land and refusing to let it leave.
          // The plate does not grab mid-drag. It used to, and near the floor
          // that made the block jump about: every frame it was inside the band
          // it was yanked flat, so the last millimetres of a lift were a fight
          // rather than a movement. The block now follows the pointer the whole
          // way down and settles when it is let go — see `onUp`.
        }
        for (const item of d.items) paint(item.id, vec.copy(item.position).add(delta), null, null)
      } else if (d.kind === 'scale') {
        const t = distanceAlongLine(ray, d.anchor, d.dir)
        if (t === null) return
        // How far the pointer has *travelled* along the handle's line, not
        // where it is aiming. `grabT` is where the press landed, which is
        // never the handle's exact centre — the handle is a ball a dozen-odd
        // pixels across — so mapping the aim straight onto the size jumped
        // the block a whole snap step before the drag had begun, and the
        // block ended up bigger than it was ever dragged to.
        let ratio = Math.max(0.02, (d.length + (t - d.grabT)) / d.length)
        if (!Number.isFinite(ratio)) return

        // Snap the size, not the multiplier. The switch names a grid in
        // millimetres and has to mean it: stepping the multiplier by a quarter moved a 40 mm
        // block in 10 mm jumps and a 42 mm one in 10.5 mm jumps, always
        // landing somewhere past the size that was wanted. Snapping the
        // dimension the handle is pulling puts it on the same millimetre grid
        // as everything else. Only for a single block — a multi-selection has
        // no one dimension to snap.
        if (snap && d.items.length === 1 && d.primary >= 0) {
          const from = d.extent[d.primary]
          ratio = Math.max(snap, snapTo(from * ratio, snap)) / from
        }

        // Same two passes as a turn, for the same reason: every block is sized
        // first, so the one lift that puts the lowest underside back on the
        // plate can be found before any of it is painted.
        d.sized ??= d.items.map((item) => ({
          position: new THREE.Vector3(),
          scale: new THREE.Vector3(),
          // A stand-in for `bottomOf` with only the scale moving — a resize
          // leaves the block's rotation alone.
          probe: {
            type: item.object.type,
            params: item.object.params,
            rotation: item.object.rotation,
            scale: [1, 1, 1],
          },
        }))

        for (let i = 0; i < d.items.length; i++) {
          const item = d.items[i]
          const sz = d.sized[i]
          sz.scale.set(
            clampScale(item.scale.x * (d.mask[0] ? ratio : 1)),
            clampScale(item.scale.y * (d.mask[1] ? ratio : 1)),
            clampScale(item.scale.z * (d.mask[2] ? ratio : 1))
          )
          // Re-derive the ratio from the clamped scale so the anchor corner
          // stays exactly where it was.
          const applied = vec.set(
            item.scale.x ? sz.scale.x / item.scale.x : 1,
            item.scale.y ? sz.scale.y / item.scale.y : 1,
            item.scale.z ? sz.scale.z / item.scale.z : 1
          )
          sz.position
            .copy(item.position)
            .sub(d.anchor)
            .applyQuaternion(quat.copy(d.quat).invert())
            .multiply(applied)
            .applyQuaternion(d.quat)
            .add(d.anchor)
        }

        // Same for a resize: the far face is pinned, so pulling the bottom
        // handle down leaves the block hanging through the floor. Lifted back
        // out, and no further — a block that was above the plate stays where
        // it was put.
        if (snap) {
          let seat = Infinity
          for (const sz of d.sized) {
            sz.probe.scale[0] = sz.scale.x
            sz.probe.scale[1] = sz.scale.y
            sz.probe.scale[2] = sz.scale.z
            seat = Math.min(seat, sz.position.y + bottomOf(sz.probe))
          }
          if (Number.isFinite(seat) && seat < 0) {
            for (const sz of d.sized) sz.position.y -= seat
          }
        }

        for (let i = 0; i < d.items.length; i++) {
          paint(d.items[i].id, d.sized[i].position, null, d.sized[i].scale)
        }
      } else if (d.kind === 'rotate') {
        if (!ray.intersectPlane(d.plane, vec)) return
        let delta = angleInPlane(vec, d.center, d.u, d.v) - d.startAngle
        if (snap) delta = snapTo(delta, d.angleStep)
        const dq = quat.setFromAxisAngle(d.axis, delta)

        // Work the whole selection out before painting any of it. A turn swings
        // the corners, so the lift that puts the lowest underside back on the
        // plate can only be known once every block has been turned — and it has
        // to be one lift applied to all of them, or the selection shears apart.
        //
        // Scratch is built once per drag and written over each frame: this runs
        // on every pointer move, and the turn itself already allocates enough.
        d.turned ??= d.items.map((item) => ({
          position: new THREE.Vector3(),
          rotation: new THREE.Euler(),
          quaternion: new THREE.Quaternion(),
          // A stand-in for `bottomOf`, carrying the shape's own measurements
          // with only the rotation moving. Scale is untouched by a turn.
          probe: {
            type: item.object.type,
            params: item.object.params,
            scale: item.object.scale,
            rotation: [0, 0, 0],
          },
        }))

        for (let i = 0; i < d.items.length; i++) {
          const item = d.items[i]
          const t = d.turned[i]
          t.position.copy(item.position).sub(d.center).applyQuaternion(dq).add(d.center)
          t.rotation.setFromQuaternion(t.quaternion.copy(dq).multiply(item.quaternion))
        }

        // Turning a block swings its underside, so a cube spun on its corner
        // ends up halfway through the floor. It is lifted back out — but only
        // out. Pulling it *down* onto the plate as well made a turn reseat
        // anything hovering near it, so a block deliberately held two
        // millimetres up could not be turned without losing its height. A turn
        // is not a move, and should not quietly become one.
        if (snap) {
          let seat = Infinity
          for (const t of d.turned) {
            t.probe.rotation[0] = t.rotation.x
            t.probe.rotation[1] = t.rotation.y
            t.probe.rotation[2] = t.rotation.z
            seat = Math.min(seat, t.position.y + bottomOf(t.probe))
          }
          if (Number.isFinite(seat) && seat < 0) {
            for (const t of d.turned) t.position.y -= seat
          }
        }

        for (let i = 0; i < d.items.length; i++) {
          paint(d.items[i].id, d.turned[i].position, d.turned[i].rotation, null)
        }
      }

      const now = performance.now()
      if (now - lastReadout.current > READOUT_MS) {
        lastReadout.current = now
        const mesh = meshes.get(d.items[0].id)
        if (mesh) {
          setLive({
            position: mesh.position.toArray(),
            rotation: [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z],
            scale: mesh.scale.toArray(),
          })
        }
        if (d.liveCut) {
          stageTransform(d.items.map((item) => staged(item.id)).filter(Boolean), d.keep)
        }
      }
    }

    /** The transform a mesh is showing right now, in the store's own terms. */
    const staged = (id) => {
      const mesh = meshes.get(id)
      if (!mesh) return null
      return {
        id,
        position: mesh.position.toArray(),
        rotation: [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z],
        scale: mesh.scale.toArray(),
      }
    }

    const onUp = () => {
      const d = drag.current
      if (!d) return
      drag.current = null
      if (controls) controls.enabled = true
      // A turn swings the ball out from under the pointer, so the hover that
      // set the cursor is long gone by the time the finger comes up.
      if (d.kind === 'rotate') setTurnCursor(false)
      endDrag()

      const patches = []
      const before = {}
      for (const item of d.items) {
        const patch = staged(item.id)
        if (!patch) continue
        before[item.id] = item.before
        patches.push(patch)
      }

      // The plate settles the build once, here, rather than tugging at it
      // every frame. A lift that finishes within a few millimetres of the
      // floor lands flat on it; one that finishes higher is left where it was
      // put. Off when the plate snap is switched off, and off while Alt is
      // held, like every other snap.
      const store = useScene.getState()
      if (d.kind === 'move-y' && patches.length && store.floorSnap && snapRef.current) {
        /** How far the lowest underside sits off the plate, for a set of places. */
        const seatOf = (places) => {
          let lowest = Infinity
          for (const [id, place] of places) {
            const o = store.objects.find((x) => x.id === id)
            if (!o) continue
            lowest = Math.min(lowest, place.position[1] + bottomOf({ ...o, rotation: place.rotation }))
          }
          return lowest
        }

        const seat = seatOf(patches.map((patch) => [patch.id, patch]))
        // A block that was already on the plate when the lift began is not
        // being landed, it is being picked up, and the plate has no business
        // pulling it back down. Without this the first couple of millimetres
        // of every lift off the floor were unreachable: let go anywhere inside
        // the band and the block dropped flat again, which reads as the lift
        // handle being broken rather than as the plate being helpful.
        const began = seatOf(d.items.map((item) => [item.id, item.before]))
        const startedOnThePlate = Number.isFinite(began) && Math.abs(began) < 1e-6

        const grab = floorGrab(snapRef.current)
        if (!startedOnThePlate && Number.isFinite(seat) && seat !== 0 && Math.abs(seat) <= grab) {
          for (const patch of patches) {
            patch.position[1] -= seat
            paint(patch.id, vec.set(...patch.position), null, null)
          }
        }
      }
      if (patches.length) {
        stageTransform(patches, d.keep)
        const blocked = commitTransform(
          before,
          d.kind === 'rotate' ? 'turn' : d.kind === 'scale' ? 'resize' : 'move',
          d.keep
        )
        // A resize is written into the shape's own numbers, and a number that
        // follows a variable isn't the block's to change — say so, rather than
        // let the drag quietly spring back.
        if (blocked?.length) {
          toast(`${blocked.join(' and ')} follows a variable — change it in Variables`, 'warn')
        }
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [rayAt, controls, stageTransform, commitTransform, setTurnCursor])

  /* --------------------------------------------------------- per frame -- */

  // Recompute the box from the live meshes every frame so it tracks a drag,
  // and keep the handles a constant size on screen.
  useFrame((_, delta) => {
    if (!boxGroup.current || !selectedIds.length) return
    const f = frameFromMeshes(selectedIds, meshes, frame.current)
    if (!f) return

    boxGroup.current.position.copy(f.center)
    boxGroup.current.quaternion.copy(f.quat)
    if (flatGroup.current) flatGroup.current.position.copy(f.center)

    const k = camera.position.distanceTo(f.center) * HANDLE_SCREEN

    // How far the box actually reaches above its centre in world terms — the
    // y half-extent of its world-aligned bounds. The bounding-sphere radius
    // would also clear it, but leaves the lift handle floating miles over
    // anything wide and flat.
    mat.makeRotationFromQuaternion(f.quat)
    const me = mat.elements
    const topY =
      Math.abs(me[1]) * f.half.x + Math.abs(me[5]) * f.half.y + Math.abs(me[9]) * f.half.z

    // The wire box is pushed a hair proud of the block on every side. It now
    // depth-tests (see the material), and a box sitting exactly on the surface
    // would fight the surface for the same depth and stitch along every edge.
    // The margin is a fraction of `k`, so it is the same hair's breadth on
    // screen at any zoom rather than a gap that opens up as you come closer.
    const shell = handles.current.shell
    if (shell) {
      const m = k * 0.15
      shell.scale.set(f.half.x * 2 + m, f.half.y * 2 + m, f.half.z * 2 + m)
    }

    // The dial: up while a lever is being swung, and left up afterwards so the
    // angle can be read and taken further. `heldDial` is cleared by the next
    // drag of any kind and by a change of selection.
    const dial = handles.current.dial
    if (dial) {
      const d = drag.current
      const turning = d?.kind === 'rotate'
      const shown = turning ? null : heldDial.current ?? hoverDial.current
      dial.visible = turning || Boolean(shown)
      if (turning) dial.scale.setScalar(d.dialRadius)
      else if (shown) {
        // Placed each frame rather than once, so the dial keeps up with a box
        // that is being turned or resized under it.
        const axis = new THREE.Vector3(...shown.axis).applyQuaternion(f.quat).normalize()
        dial.quaternion.setFromUnitVectors(UNIT_Z, axis)
        for (const child of dial.children) child.material.color.set(shown.color)
        dial.scale.setScalar((shown.along === 'z' ? f.half.z : f.half.x) + k * 4)
      }
    }

    // While a handle is being dragged it lights up and grows, and every other
    // handle fades back, so there is never a question of which one has the
    // pointer — nine resize handles and three levers sit close together, and
    // the one you meant to grab is not always the one you got.
    const active = drag.current?.handle ?? null
    const dragging = Boolean(drag.current)
    const grab = grabScale()
    const quiet = (on) => (on ? 1 : dragging ? 0.22 : null) // null: leave the resting opacity

    for (const [key, node] of Object.entries(handles.current)) {
      if (!node || key === 'shell') continue
      const { sign, lift, turn } = node.userData
      const on = key === active
      if (sign) {
        // Hovering is ignored mid-drag: the pointer is captured by whatever
        // is being dragged, and a second handle lighting up under it would
        // say two things have hold of it.
        const over = !dragging && key === hoverHandle.current
        node.position.set(sign[0] * f.half.x, sign[1] * f.half.y, sign[2] * f.half.z)
        node.scale.setScalar(k * (on ? 1.45 : over ? HANDLE_HOVER : 1) * grab)
        node.material.color.set(on ? '#7C4DFF' : '#EDEFF4')
        node.material.opacity = quiet(on) ?? (over ? 0.95 : 0.72)
      } else if (lift) {
        // Far enough above the box that it never crowds the height handle
        // sitting on the top face. It used to stand 2.2k up, which on a tall
        // block is plenty of daylight and on a flat one is none: the offset is
        // vertical, the way anybody works on a flat part is from above, and
        // seen from above a vertical offset projects to almost nothing. At
        // 3.6k the two are still distinct from a steep angle, and it costs a
        // tall block nothing — the offset is in screen units, so the cone does
        // not drift further away as the box grows.
        node.position.set(0, topY + k * 3.6, 0)
        // The one handle that is deliberately bigger than the rest, and the
        // only one that gets no trim at all.
        //
        // Every other handle has a direction you can miss it in and land on
        // nothing. Miss this one and you land on the block, which drags it
        // across the floor — the wrong axis, and a change rather than a
        // no-op. It is also the one handle that is seen end-on exactly when it
        // is most needed: a flat part is worked on from above, and from above
        // an upright cone is a disc the size of its own base. Trimmed to seven
        // tenths that disc was about sixteen pixels across.
        node.scale.setScalar(k * (on ? 1.3 : 1) * LIFT_SIZE)
        node.material.color.set(on ? '#C8B6FF' : '#7C4DFF')
        node.material.opacity = quiet(on) ?? 0.9
      } else if (turn) {
        // Stick starts at the box surface; ball sits a little beyond it.
        const start = node.userData.along === 'z' ? f.half.z : f.half.x
        const end = start + k * 4
        const [stick, ball] = node.children
        const thin = (on ? 0.12 : 0.085) * GIZMO_TRIM
        stick.scale.set(k * thin, end - start, k * thin)
        stick.position.y = (start + end) / 2
        // The ball is the whole of the handle — it is the only child that is
        // raycast — so what can be grabbed is exactly what can be seen.
        const ballR = k * (on ? 0.85 : 0.6) * grab
        ball.scale.setScalar(ballR)
        ball.position.y = end
        // The lever keeps its axis colour and goes white-hot at the ball when
        // it is the one turning; its colour is what says which axis, so it
        // must not change to say "active".
        ball.material.color.set(on ? '#FFFFFF' : node.userData.color)
        ball.material.opacity = quiet(on) ?? 0.85
        stick.material.opacity = on ? 1 : dragging ? 0.15 : 0.55
      }
    }

    /* ------------------------------------------------ the live readout -- */

    const divs = tagDivs.current
    if (divs.dim0 || divs.note) {
      /** The shown value, easing toward the real one. */
      const smooth = (key, target) => {
        const store = eased.current
        const from = store[key]
        if (!Number.isFinite(from)) {
          store[key] = target
          return target
        }
        // Time-based, so the ease feels the same on a slow frame as a fast one.
        const next = from + (target - from) * (1 - Math.exp(-delta / EASE_SECONDS))
        store[key] = Math.abs(target - next) < EASE_SETTLED ? target : next
        return store[key]
      }

      if (divs.note) divs.note.style.display = 'none'
      const d = drag.current

      /**
       * Beside whichever of the four edges along `slot` faces the camera.
       *
       * Held rather than recomputed outright: the label keeps the edge it is
       * on until another is clearly nearer, and doesn't reconsider at all
       * while a drag is in flight. Picking the nearest every frame made the
       * label hop from one edge of the box to another as the camera crossed
       * the halfway point or the box grew past it — a far bigger jump than
       * any number it was showing.
       */
      const beside = (slot, out) => {
        const chosen = edgeChoice.current
        if (!d || chosen[slot] === undefined) {
          const away = EDGES_ALONG[slot].map((sign) =>
            camera.position.distanceTo(
              tagPoint
                .set(sign[0] * f.half.x, sign[1] * f.half.y, sign[2] * f.half.z)
                .applyQuaternion(f.quat)
                .add(f.center)
            )
          )
          let best = 0
          for (let i = 1; i < away.length; i++) if (away[i] < away[best]) best = i
          const held = chosen[slot]
          if (held === undefined || away[best] < away[held] * 0.9) chosen[slot] = best
        }
        const sign = EDGES_ALONG[slot][chosen[slot] ?? 0]
        out
          .set(sign[0] * f.half.x, sign[1] * f.half.y, sign[2] * f.half.z)
          .applyQuaternion(f.quat)
          .add(f.center)
        // Clear of the edge, straight out from the box.
        tagOut.set(sign[0], sign[1], sign[2]).applyQuaternion(f.quat).normalize()
        return out.addScaledVector(tagOut, k * 2)
      }

      // The chip that says why there is nothing to grab, over the block where
      // the handles would otherwise be.
      const lockGroup = tagGroups.current.lock
      if (lockGroup) lockGroup.position.set(f.center.x, f.center.y + topY + k * 2.4, f.center.z)

      // The words editor sits where the readout sits: over the block, clear of
      // its top.
      const wordsGroup = tagGroups.current.words
      if (wordsGroup) {
        wordsGroup.position.set(f.center.x, f.center.y + topY + k * 3.4, f.center.z)
      }

      /*
       * How much room is left between what is picked and the nearest thing it
       * is not, drawn as a line between the two nearest points with the number
       * sitting on it.
       *
       * The line is the half of this that makes it usable. "14.1 mm to the
       * cube" on a plate with three cubes on it is a riddle; a line touching
       * the one it means is not. It also shows *where* the two are closest,
       * which for two blocks that are side by side and also one above the
       * other is not obvious from the number at all.
       */
      const near = nearestNeighbour(useScene.getState().selectedIds, useScene.getState().objects, meshes)
      nearGap.current = near
      const span = gapLine.current
      const div = divs.gap
      if (near && editing !== 'gap') {
        const text = `${fixed1(near.gap)} mm to the ${(SHAPE_LABEL[near.type] ?? 'block').toLowerCase()}`
        if (div) {
          if (div.textContent !== text) div.textContent = text
          div.style.display = ''
          const cls = drag.current ? 'live-gap moving' : 'live-gap'
          if (div.className !== cls) div.className = cls
        }
        if (span) {
          const pos = span.geometry.attributes.position
          pos.setXYZ(0, near.from[0], near.from[1], near.from[2])
          pos.setXYZ(1, near.to[0], near.to[1], near.to[2])
          pos.needsUpdate = true
          // Two blocks that touch have no line to draw, only a number.
          span.visible = near.gap > 1e-6
        }
        const g = tagGroups.current.gap
        if (g) {
          // On the line, nudged clear of it so the two do not sit on top of
          // one another, and a little way out of the block when there is no
          // line to sit on.
          g.position.set(
            (near.from[0] + near.to[0]) / 2,
            (near.from[1] + near.to[1]) / 2 + k * (near.gap > 1e-6 ? 1.1 : 2.2),
            (near.from[2] + near.to[2]) / 2
          )
        }
      } else {
        if (div) div.style.display = 'none'
        if (span) span.visible = false
      }

      const note = (text) => {
        if (!divs.note) return
        divs.note.textContent = text
        divs.note.style.display = ''
        const cls = drag.current ? 'live-note turning' : 'live-note'
        if (divs.note.className !== cls) divs.note.className = cls
        const g = tagGroups.current.note
        if (g) {
          g.position.set(f.center.x, smooth('noteY', f.center.y + topY + k * 3.4), f.center.z)
        }
      }

      /*
       * How big the block is, always, along every axis — small and in the
       * colour of the box it labels, so it is there to glance at rather than
       * something to go and find. Read off the box itself, so it is what the
       * block measures rather than what it was asked for.
       *
       * An axis a resize is currently pulling steps forward: it takes that
       * axis's own colour, the one the rail and the turn levers use, and a
       * heavier chip. The rest stay as they were.
       */
      const size = [f.half.x * 2, f.half.y * 2, f.half.z * 2]
      liveSize.current = size
      const scaling = d?.kind === 'scale'
      for (let i = 0; i < 3; i++) {
        const g = tagGroups.current[`dim${i}`]
        if (g) g.position.copy(beside(i, tagPoint))

        const div = divs[`dim${i}`]
        if (!div) continue // being typed into: React owns it this frame
        const axis = axisOf(i)
        const lit = scaling && d.mask[i]
        const [valueEl, varEl] = div.children
        const text = `${axis.label} ${fixed1(smooth(`dim${i}`, size[i]))} mm`
        // Only touch the DOM when something actually changed; these run every
        // frame for as long as anything is selected.
        if (valueEl && valueEl.textContent !== text) valueEl.textContent = text
        if (varEl && varEl.textContent !== boundNames[i]) varEl.textContent = boundNames[i]
        const className = `live-dim${lit ? ' on' : ''}${boundNames[i] ? ' bound' : ''}`
        if (div.className !== className) div.className = className
        const color = lit ? axis.color : ''
        if (div.style.color !== color) div.style.color = color
      }

      /*
       * The arrows on the edges, saying the same thing the lit numbers do.
       *
       * They sit on the edge the number for that axis has already chosen, so
       * the two read as one annotation rather than two — and because that
       * choice is frozen for the length of a drag (see `beside`), the arrow
       * holds still while the block changes under it instead of hopping from
       * one edge to another as the box grows past the camera.
       *
       * Laid out in the box's own space, which is what makes the whole thing
       * three lines of arithmetic: the group is parented to the box frame, so
       * the edge midpoint is just the half-extents with the drag axis zeroed,
       * and pointing the arrow along the axis is one `setFromUnitVectors`.
       *
       * The heads take a fixed size on screen like every other piece of
       * chrome, but never more than a third of the edge each — on a 2 mm plate
       * two screen-sized arrowheads would otherwise meet in the middle and the
       * shaft would invert.
       */
      const halves = [f.half.x, f.half.y, f.half.z]
      for (let slot = 0; slot < 3; slot++) {
        const node = handles.current[`edge${slot}`]
        if (!node) continue
        const reach = halves[slot]
        const on = scaling && Boolean(d.mask[slot]) && reach > 1e-6
        node.visible = on
        if (!on) continue

        const sign = EDGES_ALONG[slot][edgeChoice.current[slot] ?? 0]
        node.position.set(sign[0] * f.half.x, sign[1] * f.half.y, sign[2] * f.half.z)
        node.quaternion.setFromUnitVectors(UNIT_Y, AXIS_DIRS[slot])

        const head = Math.min(k * 0.85, (reach * 2) / 3)
        const [shaft, capUp, capDown] = node.children
        shaft.scale.set(k * 0.075, Math.max(reach * 2 - head * 2, 1e-4), k * 0.075)
        for (const [cap, way] of [[capUp, 1], [capDown, -1]]) {
          cap.scale.set(k * 0.28, head, k * 0.28)
          cap.position.y = way * (reach - head / 2)
        }
        const edgeColor = axisOf(slot).color
        for (const child of node.children) child.material.color.set(edgeColor)
      }

      // A turn in flight, or one that has been let go of and is still being
      // read. Same number either way: the dial without its angle is a ruler
      // with no markings, which is what made the angle impossible to work at.
      const turnSlot = d?.kind === 'rotate' ? d.slot : (!d && heldDial.current?.slot)
      if (turnSlot !== false && turnSlot !== undefined && turnSlot !== null) {
        const id = d ? d.items[0].id : useScene.getState().selectedIds[0]
        const mesh = meshes.get(id)
        const axis = axisOf(turnSlot)
        if (mesh && axis) {
          const turned = THREE.MathUtils.radToDeg(mesh.rotation.toArray()[turnSlot]) * axis.sign
          liveTurn.current = turned
          note(`${axis.label} ${fixed1(smooth('turn', turned))}°`)
          if (divs.note) divs.note.style.color = axis.color
        }
      } else if (d?.kind === 'move-xz' || d?.kind === 'move-y') {
        const mesh = meshes.get(d.items[0].id)
        if (mesh) {
          if (divs.note) divs.note.style.color = ''
          // The rail's names and the rail's idea of height: X across, Y away
          // from you, and Z the underside's height off the plate.
          note(
            d.kind === 'move-y'
              ? (() => {
                  const up = (d.seat ?? 0) + (mesh.position.y - (d.leadY ?? mesh.position.y))
                  const shown = smooth('z', up)
                  return `Z ${fixed1(shown)} mm${Math.abs(up) < 1e-6 ? ' · on the plate' : ''}`
                })()
              : `X ${fixed1(smooth('x', mesh.position.x))} · Y ${fixed1(smooth('y', -mesh.position.z))} mm`
          )
        }
      }
    }

    /*
     * Take away the handles the block is standing in front of.
     *
     * Handles draw with depth testing off, so they sit cleanly on top of
     * everything instead of being half-buried in the block they belong to.
     * The cost is that the ones on the far side show through as well — and
     * those cannot be used: the block's own surface is nearer along that ray,
     * so pressing one grabs the block and slides it across the floor. A
     * control that does something else when you press it is worse than no
     * control, so the ones out of reach go away and the box stops promising
     * more than it has.
     *
     * The test is a ray from the camera to the handle, run against the blocks
     * themselves rather than against the selection's box: a ball leaves its
     * box's corners out in the open, and those corners really are reachable.
     * Against every visible block, not just the selected ones, because a
     * block parked in front is just as much in the way. Frozen while a drag
     * is in flight, so the handle in your hand can never vanish underneath
     * it, and throttled the rest of the time.
     */
    const now = performance.now()
    if (!dragging && now - occludeAt.current > OCCLUDE_MS) {
      occludeAt.current = now
      const blocks = []
      for (const mesh of meshes.values()) if (mesh.visible) blocks.push(mesh)

      for (const [key, node] of Object.entries(handles.current)) {
        if (!node || key === 'shell' || key === 'dial') continue
        // The edge arrows are a drawing of what a drag is doing, not something
        // to grab, so there is nothing to take away when they are out of
        // reach — and their visibility is owned by the drag, a frame at a
        // time. Written in both places the two took turns at the rate this is
        // throttled to, and the arrows stayed on the box afterwards, blinking.
        // The dial is skipped just above for the same reason.
        if (node.userData.edge) continue
        // A locked block has no handles at all, and invisible is also
        // unhittable — R3F does not raycast what it does not draw. It is
        // settled here rather than every frame because this is the one place
        // that owns `visible` for anything you can grab: written in both, the
        // two took turns, and the handles blinked at the rate this is
        // throttled to.
        if (lockedRef.current) {
          node.visible = false
          continue
        }
        // A lever is grabbed by the ball on its end, not by the stick.
        const grabbable = node.userData.turn ? node.children[1] : node
        grabbable.getWorldPosition(reachPoint)
        reachDir.subVectors(reachPoint, camera.position)
        const reach = reachDir.length()
        if (reach < 1e-6) continue

        reachRay.set(camera.position, reachDir.divideScalar(reach))
        // Stop short of the handle itself by half its own size, so a ray that
        // merely grazes the corner it sits on doesn't count as blocked.
        reachRay.far = reach - k * 0.5
        node.visible = reachRay.far <= 0 || reachRay.intersectObjects(blocks, false).length === 0
      }
    }
  })

  if (!selectedIds.length) return null

  const bind = (key, extra) => (node) => {
    if (node) {
      Object.assign(node.userData, extra)
      handles.current[key] = node
    } else delete handles.current[key]
  }

  return (
    <>
      {/* turns with the block */}
      <group ref={boxGroup}>
        {/*
          Which sides a resize is pulling, said on the block rather than only
          in the numbers.
          
          A drag on a bottom corner changes two dimensions at once and a drag
          on the top changes a third, and until you have learnt which handle is
          which, the only way to find out is to pull one and watch. These are
          the answer to "what is about to change": a double-headed arrow laid
          along the edge of each axis the drag is actually pulling, in that
          axis's own colour — the same colour its number takes at the same
          moment, and the same colour the rail and the turn levers give it.
          
          Inside the box frame, so they turn with the block for free, and on
          the same edge the number for that axis has chosen, so the arrow and
          the millimetres are plainly about one thing. Not raycast: this is a
          drawing of what is happening, not something to grab.
        */}
        {[0, 1, 2].map((slot) => (
          <group key={slot} ref={bind(`edge${slot}`, { edge: true })} visible={false}>
            <mesh renderOrder={3} raycast={() => null}>
              <cylinderGeometry args={[1, 1, 1, 8]} />
              <meshBasicMaterial transparent opacity={0.95} depthTest={false} toneMapped={false} />
            </mesh>
            <mesh renderOrder={3} raycast={() => null}>
              <coneGeometry args={[1, 1, 14]} />
              <meshBasicMaterial transparent opacity={0.95} depthTest={false} toneMapped={false} />
            </mesh>
            <mesh renderOrder={3} raycast={() => null} rotation={[Math.PI, 0, 0]}>
              <coneGeometry args={[1, 1, 14]} />
              <meshBasicMaterial transparent opacity={0.95} depthTest={false} toneMapped={false} />
            </mesh>
          </group>
        ))}

        <lineSegments ref={bind('shell', {})} raycast={() => null}>
          <edgesGeometry args={[new THREE.BoxGeometry(1, 1, 1)]} />
          {/* Depth-tested on purpose. Drawn without it, all twelve edges came
              through, so the three hidden behind the block were painted across
              its front faces — a cube picked up a Y-shaped crease from its own
              back corner and looked folded where it is perfectly flat. The
              block occludes its own far edges now, the way it occludes
              everything else. */}
          <lineBasicMaterial color="#7C4DFF" transparent opacity={0.62} />
        </lineSegments>

        {scaleHandles.map((def) => (
          <mesh
            key={def.key}
            ref={bind(def.key, { sign: def.handle })}
            renderOrder={3}
            onPointerDown={(e) => startScale(def, e)}
            // A mouse only. A finger has no hover — the first a touchscreen
            // hears of a pointer is that it is already pressing — and some
            // browsers fire one anyway on tap, which would leave a handle
            // swollen after the finger had gone.
            onPointerOver={(e) => {
              if (e.pointerType === 'mouse') hoverHandle.current = def.key
            }}
            onPointerOut={() => {
              if (hoverHandle.current === def.key) hoverHandle.current = null
            }}
          >
            <boxGeometry args={[1, 1, 1]} />
            <meshBasicMaterial
              color="#EDEFF4"
              transparent
              opacity={0.72}
              depthTest={false}
              toneMapped={false}
            />
          </mesh>
        ))}

        {/* turn levers: swing the ball, the block turns about that axis */}
        {TURN_HANDLES.map((def) => (
          <group
            key={def.key}
            ref={bind(def.key, { turn: def.key, along: def.along, color: def.color })}
            rotation={def.rotation}
            onPointerDown={(e) => startTurn(def, e)}
            onPointerOver={() => {
              if (drag.current) return
              hoverDial.current = def
              setTurnCursor(true)
            }}
            onPointerOut={() => {
              if (hoverDial.current === def) hoverDial.current = null
              if (!drag.current) setTurnCursor(false)
            }}
          >
            {/* The stick is drawn, not grabbed. It is there to say which way
                the ball reaches and what it swings about; taking hold of it
                anywhere along its length made a line that crosses half the
                box — and, at a grazing angle, crosses the lift cone — into a
                turn you did not ask for. The ball is the handle. */}
            <mesh renderOrder={2} raycast={() => null}>
              <cylinderGeometry args={[1, 1, 1, 6]} />
              <meshBasicMaterial
                color={def.color}
                transparent
                opacity={0.55}
                depthTest={false}
                toneMapped={false}
              />
            </mesh>
            {/* The ball is both what is seen and what is hit, so there is no
                halo of dead space around it and nothing invisible to miss.
                Round enough that its facets sit within a percent of the
                silhouette they are standing in for. */}
            <mesh renderOrder={4}>
              <sphereGeometry args={[1, 18, 14]} />
              <meshBasicMaterial
                color={def.color}
                transparent
                opacity={0.85}
                depthTest={false}
                toneMapped={false}
              />
            </mesh>
          </group>
        ))}
      </group>

      {/* The live readout, on the thing being changed rather than off in the
          rail: while a drag is in flight the numbers are where the eyes
          already are. Mounted on drag start and written to by hand each
          frame — see the useFrame above. */}
      {[0, 1, 2].map((slot) => (
        <group
          key={slot}
          ref={(g) => {
            tagGroups.current[`dim${slot}`] = g
          }}
        >
          <Html zIndexRange={[25, 15]} style={{ pointerEvents: 'none' }}>
            {editing === slot ? (
              <input
                className="live-dim-input"
                defaultValue={fixed1(liveSize.current[slot])}
                autoFocus
                onFocus={(e) => e.target.select()}
                onBlur={(e) => applyDim(slot, e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') applyDim(slot, e.currentTarget.value)
                  if (e.key === 'Escape') setEditing(null)
                }}
              />
            ) : (
              <div
                className="live-dim"
                ref={(el) => {
                  tagDivs.current[`dim${slot}`] = el
                }}
                title={
                  boundNames[slot]
                    ? `Follows "${boundNames[slot]}" — open it in Variables`
                    : multi
                      ? 'Pick a single block to type a size in'
                      : 'Click to type a size'
                }
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  if (multi) return
                  // A side driven by a variable can't be typed into here, so
                  // the click goes where the number actually lives.
                  if (bound[slot].id) {
                    useUI.getState().revealVariable(bound[slot].id)
                    return
                  }
                  setEditing(slot)
                }}
              >
                <span />
                <span className="live-var" />
              </div>
            )}
          </Html>
        </group>
      ))}

      {wordsOpen && (
        <group
          ref={(g) => {
            tagGroups.current.words = g
          }}
        >
          <Html zIndexRange={[25, 15]} style={{ pointerEvents: 'none' }}>
            <input
              className="live-dim-input live-words-input"
              defaultValue={
                useScene.getState().objects.find((o) => o.id === wordsOpen)?.params.text ?? ''
              }
              autoFocus
              onFocus={(e) => e.target.select()}
              onBlur={(e) => applyWords(e.target.value, wordsOpen)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') applyWords(e.currentTarget.value, wordsOpen)
                if (e.key === 'Escape') setWordsOpen(null)
              }}
            />
          </Html>
        </group>
      )}

      {/* The plate is drawn in greys — #2B3140 for its squares and #3A4254 for
          its heavier lines — so a grey measurement line reads as one more of
          them. This is the pale violet the align guides and the ghost boxes
          already use, which means "this is a measurement, not part of the
          build" everywhere else in the app too. */}
      <lineSegments ref={gapLine} geometry={gapGeometry} visible={false} raycast={() => null}>
        <lineBasicMaterial color="#C8B6FF" transparent opacity={0.95} depthTest={false} />
      </lineSegments>

      {locked && (
        <group
          ref={(g) => {
            tagGroups.current.lock = g
          }}
        >
          <Html zIndexRange={[25, 15]} style={{ pointerEvents: 'none' }}>
            <div className="live-lock">Locked</div>
          </Html>
        </group>
      )}

      {(
        <group
          ref={(g) => {
            tagGroups.current.gap = g
          }}
        >
          <Html zIndexRange={[25, 15]} style={{ pointerEvents: 'none' }}>
            {editing === 'gap' ? (
              <input
                className="live-dim-input"
                defaultValue={fixed1(nearGap.current?.gap ?? 0)}
                autoFocus
                onFocus={(e) => e.target.select()}
                onBlur={(e) => applyGap(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') applyGap(e.currentTarget.value)
                  if (e.key === 'Escape') setEditing(null)
                }}
              />
            ) : (
              <div
                className="live-gap"
                ref={(el) => {
                  tagDivs.current.gap = el
                }}
                style={{ display: 'none' }}
                // Typeable only once the block has been put down: mid-drag the
                // number is changing under the pointer.
                title={dragging ? '' : 'Click to type a gap'}
                onPointerDown={(e) => !dragging && e.stopPropagation()}
                onClick={() => {
                  if (dragging || !nearGap.current) return
                  setEditing('gap')
                }}
              />
            )}
          </Html>
        </group>
      )}

      {(dragging || heldTurn) && (
        <group
          ref={(g) => {
            tagGroups.current.note = g
          }}
        >
          <Html zIndexRange={[25, 15]} style={{ pointerEvents: 'none' }}>
            {editing === 'turn' ? (
              <input
                className="live-dim-input"
                defaultValue={fixed1(liveTurn.current)}
                autoFocus
                onFocus={(e) => e.target.select()}
                onBlur={(e) => applyTurn(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter') applyTurn(e.currentTarget.value)
                  if (e.key === 'Escape') setEditing(null)
                }}
              />
            ) : (
              <div
                className="live-note"
                ref={(el) => {
                  tagDivs.current.note = el
                }}
                style={{ display: 'none' }}
                // Only typeable once the lever has been let go of: mid-swing
                // the number is changing under the pointer.
                title={dragging ? '' : 'Click to type a turn'}
                onPointerDown={(e) => !dragging && e.stopPropagation()}
                onClick={() => {
                  if (dragging || !heldDial.current) return
                  setEditing('turn')
                }}
              />
            )}
          </Html>
        </group>
      )}

      {/* world-aligned: lifting is always along world up, and the turning
          dial has to hold still while the lever swings around it */}
      <group ref={flatGroup}>
        <group ref={bind('dial', {})} visible={false}>
          <lineSegments geometry={dialGeometry} renderOrder={2} raycast={() => null}>
            <lineBasicMaterial transparent opacity={0.9} depthTest={false} toneMapped={false} />
          </lineSegments>
        </group>

        <mesh ref={bind('lift', { lift: true })} renderOrder={3} onPointerDown={startLift}>
          <coneGeometry args={[0.72, 1.5, 16]} />
          <meshBasicMaterial
            color="#7C4DFF"
            transparent
            opacity={0.75}
            depthTest={false}
            toneMapped={false}
          />
        </mesh>

      </group>
    </>
  )
}
