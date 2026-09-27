/**
 * The shape registry — the single source of truth for what can be built.
 *
 * A shape definition is:
 *
 *   { type, label, family, color, blurb, params, build }
 *
 * `params` is the spec list the properties panel renders and the cache keys
 * on; `build(params)` returns a geometry centred on the origin with +y up.
 * Adding a shape means adding one entry here and one icon — the tray, the
 * panel, persistence, undo and the exporters all pick it up for free.
 *
 * Two families: `solid` for the plain primitives, `generator` for the shapes
 * whose parameters describe a mechanism rather than a box.
 *
 * Lengths are millimetres — one world unit is 1 mm. Defaults are chosen so a
 * fresh shape drops with a 20 mm footprint, the size of the yard's grid
 * squares, so anything placed sits on the grid like a building block.
 */
import { choice, deg, defaultsOf, int, mesh, normalize, num, paramsKey, sketch, text, visibleSpecs } from './params'
import {
  buildCone,
  buildCube,
  buildCylinder,
  buildPipe,
  buildPyramid,
  buildSphere,
  buildStar,
  buildTorus,
  buildWedge,
} from './builders/primitives'
import { buildGear } from './builders/gear'
import { buildThread } from './builders/thread'
import { buildKnot, buildSpring } from './builders/spring'
import { buildText, DEFAULT_TEXT } from './builders/text'
import { DEFAULT_FAMILY, FONT_OPTIONS } from './fonts/catalogue'
import { buildModel } from './builders/model'
import { buildSketch } from './builders/sketch'

/**
 * The largest a length may be, in millimetres. Ten metres.
 *
 * There has to be a number here, because `coerce` clamps and something has to
 * stop a typo becoming a shape with no end to it. It does not have to be a
 * number anybody meets: it was 160, which is not a limit so much as an
 * opinion, and a wrong one — it was narrower than the plate itself, so a
 * block could not be made to span the thing it stands on. Nothing is printed at ten
 * metres either, but at that size the number has stopped being a rule about
 * what you are allowed to build and gone back to being a guard against
 * nonsense, which is all it was ever for.
 */
export const MAX_LENGTH = 10_000

/**
 * A length, in millimetres. `length: true` is what the v3 -> v4 migration
 * looks for when it scales an older build up into millimetres, so a size that
 * doesn't go through here won't be found: put every length through it. It is
 * also what the rail reads to decide a length gets a box to type in and no
 * slider — see `ui/PropertiesPanel`.
 */
const size = (key, label, def, opts) =>
  num(key, label, def, { min: 0.4, max: MAX_LENGTH, step: 2, unit: 'mm', length: true, ...opts })
const smoothness = (def = 32) => int('sides', 'Smoothness', def, { min: 3, max: 96 })

/**
 * Taking the edges off.
 *
 * `edge` is how far back the edge comes, in millimetres; `edgeStyle` says
 * whether it comes off as a quarter round or as a flat bevel. Zero is a sharp
 * edge, which is what every shape had before this existed — so every build
 * saved before it opens exactly as it did.
 *
 * Builders clamp it against their own smallest dimension, since half a 6 mm
 * plate cannot lose 20 mm of edge. That lets the slider offer a range that
 * suits a big block without breaking a small one.
 */
const EDGE_STYLES = [
  { value: 'round', label: 'Round' },
  { value: 'bevel', label: 'Bevel' },
]
const edge = () =>
  num('edge', 'Edge', 0, { min: 0, max: MAX_LENGTH, step: 0.5, unit: 'mm', length: true })
const edgeStyle = () => choice('edgeStyle', 'Edge shape', 'round', EDGE_STYLES)
/**
 * How far round a round shape goes, in degrees. A full turn is the whole
 * thing; anything less and it is a wedge cut out of it, which is what makes a
 * tube look like a pac-man.
 *
 * Every round shape uses this one, under this one name. The ball used to call
 * it "Slice" and everything else "Sweep", which is two names for one idea —
 * and the ball's was a different key, so the two could not be bound to the
 * same variable.
 *
 * The floor is ten degrees rather than zero: at zero there is no shape left to
 * build, and a slider that can be dragged to nothing is a slider that can make
 * a block disappear.
 *
 * The step has to divide what is left of the range, or the slider cannot reach
 * a whole turn: stepping by fifteen from ten lands on 355 and then overshoots,
 * so once a shape had been cut there was no dragging it back to round.
 */
const sweep = () => deg('sweep', 'Sweep', 360, { min: 10, max: 360, step: 10 })
const HAND = [
  { value: 'right', label: 'Right' },
  { value: 'left', label: 'Left' },
]

/**
 * How a part-swept pipe finishes.
 *
 * Flat is the cut face the extrusion leaves, and is what every pipe was
 * before this — so the default is not a style anybody chose, it is the old
 * shape kept exactly. Round takes the wall's own thickness across as a half
 * circle, which is the bent tube people are picturing when they stand a
 * cylinder at each end of a C by hand and then have to keep the two in place
 * every time the radius moves.
 *
 * `when` hides it on a pipe swept the whole way round: a closed ring has no
 * ends, so the buttons would be asking about something that is not there.
 * The value is still kept — see `shapes/params` — so a pipe wound back and
 * forth past a whole turn does not lose the ends it was given.
 */
const ENDS = [
  { value: 'flat', label: 'Flat' },
  { value: 'round', label: 'Round' },
]

/**
 * The two open ends of a part-swept pipe, as places another block can stand
 * on — see `scene/spots`.
 *
 * The middle of the wall at each cut face, at half height, facing out along
 * the sweep. This is the one place in the app where "the end of the pipe"
 * exists as something with a position, and it is worked out from the radius,
 * the wall and the sweep, so it goes where they send it. A cap standing on
 * one stays capping it.
 *
 * A pipe swept the whole way round has neither, and says so by offering
 * nothing: `scene/follow` reads that as the spot being gone and lets the
 * block go where it stands rather than moving it somewhere invented.
 *
 * The profile is extruded up the internal Y, so the arc lies across X and Z
 * and the ends face along the tangent — out of the material at the far end
 * of the sweep, and backwards out of it at the near end.
 */
function pipeSpots({ radius, wall, sweep }) {
  if (sweep >= 359.5) return []
  const inner = Math.max(0.01, radius - wall)
  const mid = (radius + inner) / 2
  const arc = (sweep * Math.PI) / 180
  return [
    { key: 'endA', label: 'end', point: [mid, 0, 0], normal: [0, 0, -1], up: [0, 1, 0] },
    {
      key: 'endB',
      label: 'end',
      point: [mid * Math.cos(arc), 0, mid * Math.sin(arc)],
      normal: [-Math.sin(arc), 0, Math.cos(arc)],
      up: [0, 1, 0],
    },
  ]
}

export const SHAPE_DEFS = [
  {
    type: 'model',
    label: 'Model',
    family: 'generator',
    color: '#C3CAD9',
    // Imported, not placed: the tray has nothing to offer for this one, so it
    // is hidden from it and arrives only by way of Import.
    imported: true,
    params: [mesh()],
    build: buildModel,
  },
  {
    type: 'sketch',
    label: 'Drawing',
    family: 'generator',
    color: '#16C1C1',
    blurb: 'An outline — drawn here or imported from an SVG — lifted into a solid.',
    // Not placed from the tray: a drawing with nothing in it is not a shape
    // anybody wanted, so one arrives either out of a file or out of the
    // editor, already holding something.
    imported: true,
    params: [
      sketch(),
      size('thickness', 'Thickness', 5),
      smoothness(32),
      edge(),
      edgeStyle(),
    ],
    build: buildSketch,
  },
  {
    type: 'text',
    label: 'Text',
    family: 'generator',
    color: '#35C46B',
    params: [
      text('text', 'Words', DEFAULT_TEXT),
      size('size', 'Letter height', 20),
      size('thickness', 'Thickness', 5),
      choice('font', 'Typeface', DEFAULT_FAMILY, FONT_OPTIONS),
      int('curve', 'Smoothness', 6, { min: 1, max: 12 }),
      edge(),
      edgeStyle(),
    ],
    build: buildText,
  },
  {
    type: 'cube',
    label: 'Cube',
    family: 'solid',
    color: '#FFC93D',
    params: [
      size('width', 'Width', 20),
      size('height', 'Height', 20),
      size('depth', 'Depth', 20),
      edge(),
      edgeStyle(),
    ],
    build: buildCube,
  },
  {
    type: 'sphere',
    label: 'Ball',
    family: 'solid',
    color: '#2E7DF6',
    params: [
      size('radius', 'Radius', 10),
      smoothness(32),
      int('rings', 'Rings', 24, { min: 2, max: 64 }),
      sweep(),
    ],
    build: buildSphere,
  },
  {
    type: 'cone',
    label: 'Cone',
    family: 'solid',
    color: '#FF5A47',
    params: [
      size('radius', 'Radius', 10),
      size('height', 'Height', 20),
      smoothness(32),
      sweep(),
      edge(),
      edgeStyle(),
    ],
    build: buildCone,
  },
  {
    type: 'cylinder',
    label: 'Tube',
    family: 'solid',
    color: '#35C46B',
    params: [
      size('bottomRadius', 'Bottom', 10),
      size('topRadius', 'Top', 10, { min: 0 }),
      size('height', 'Height', 20),
      smoothness(32),
      sweep(),
      edge(),
      edgeStyle(),
    ],
    build: buildCylinder,
  },
  {
    type: 'pyramid',
    label: 'Pyramid',
    family: 'solid',
    color: '#FF8A3D',
    params: [
      size('radius', 'Base', 14.4),
      size('height', 'Height', 20),
      int('sides', 'Sides', 4, { min: 3, max: 16 }),
    ],
    build: buildPyramid,
  },
  {
    type: 'torus',
    label: 'Donut',
    family: 'solid',
    color: '#FF5FA2',
    params: [
      size('radius', 'Radius', 6.8),
      size('tube', 'Thickness', 3.2),
      int('segments', 'Smoothness', 40, { min: 3, max: 96 }),
      int('sides', 'Roundness', 18, { min: 3, max: 48 }),
      sweep(),
    ],
    build: buildTorus,
  },
  {
    type: 'wedge',
    label: 'Ramp',
    family: 'solid',
    color: '#16C1C1',
    params: [size('width', 'Width', 20), size('height', 'Height', 20), size('depth', 'Depth', 20)],
    build: buildWedge,
  },
  {
    type: 'pipe',
    label: 'Pipe',
    family: 'solid',
    color: '#7C4DFF',
    params: [
      size('radius', 'Radius', 10),
      size('wall', 'Wall', 2.4, { max: 40, step: 0.4 }),
      size('height', 'Height', 20),
      smoothness(48),
      sweep(),
      choice('ends', 'Ends', 'flat', ENDS, { when: (p) => p.sweep < 359.5 }),
      edge(),
      edgeStyle(),
    ],
    build: buildPipe,
    spots: pipeSpots,
  },
  {
    type: 'star',
    label: 'Star',
    family: 'solid',
    color: '#D6E24A',
    params: [
      int('points', 'Points', 5, { min: 3, max: 24 }),
      size('radius', 'Radius', 10),
      size('innerRadius', 'Inner', 4.4),
      size('height', 'Thickness', 6),
      deg('twist', 'Twist', 0, { min: -360, max: 360, step: 15 }),
    ],
    build: buildStar,
  },

  /* ------------------------------------------------------- generators -- */

  {
    type: 'gear',
    label: 'Gear',
    family: 'generator',
    color: '#A9744F',
    blurb: 'Involute spur gear — two gears of the same tooth size mesh.',
    params: [
      int('teeth', 'Teeth', 16, { min: 6, max: 80 }),
      size('module', 'Tooth size', 1.2, { min: 0.2, max: 8, step: 0.1 }),
      size('thickness', 'Thickness', 5, { max: 60 }),
      choice('pressureAngle', 'Tooth angle', 20, [
        { value: 14.5, label: '14.5°' },
        { value: 20, label: '20°' },
        { value: 25, label: '25°' },
      ]),
      size('bore', 'Hole', 4, { min: 0, max: 80, step: 1 }),
      deg('helix', 'Helix', 0, { min: -45, max: 45, step: 5 }),
    ],
    build: buildGear,
  },
  {
    type: 'thread',
    label: 'Screw',
    family: 'generator',
    color: '#EDEFF4',
    blurb: 'Threaded rod with an ISO metric profile.',
    params: [
      size('diameter', 'Diameter', 12, { max: 80 }),
      size('pitch', 'Pitch', 3.2, { min: 0.4, max: 20, step: 0.2 }),
      size('length', 'Length', 28, { max: 160 }),
      deg('angle', 'Thread angle', 60, { min: 20, max: 100, step: 5 }),
      int('starts', 'Starts', 1, { min: 1, max: 6 }),
      choice('hand', 'Hand', 'right', HAND),
      smoothness(32),
    ],
    build: buildThread,
  },
  {
    type: 'spring',
    label: 'Spring',
    family: 'generator',
    color: '#8A93A5',
    blurb: 'Round-wire coil.',
    params: [
      size('radius', 'Coil radius', 8),
      size('wire', 'Wire', 1.6, { min: 0.2, max: 20, step: 0.2 }),
      num('turns', 'Turns', 5, { min: 0.25, max: 40, step: 0.5 }),
      size('height', 'Height', 24, { max: 160 }),
      int('sides', 'Smoothness', 10, { min: 3, max: 32 }),
      choice('hand', 'Hand', 'right', HAND),
    ],
    build: buildSpring,
  },
  {
    type: 'knot',
    label: 'Knot',
    family: 'generator',
    color: '#FF5FA2',
    blurb: 'Torus knot — p turns one way, q the other.',
    params: [
      size('radius', 'Radius', 8),
      size('tube', 'Thickness', 2.4, { min: 0.2, max: 20, step: 0.2 }),
      int('p', 'P', 2, { min: 1, max: 12 }),
      int('q', 'Q', 3, { min: 1, max: 12 }),
      int('sides', 'Smoothness', 12, { min: 3, max: 32 }),
    ],
    build: buildKnot,
  },
]

const byType = new Map(SHAPE_DEFS.map((d) => [d.type, d]))

/** Unknown types fall back to the cube rather than crashing a loaded scene. */
export const getShapeDef = (type) => byType.get(type) ?? byType.get('cube')

export const SHAPE_TYPES = SHAPE_DEFS.map((d) => d.type)
export const SOLIDS = SHAPE_DEFS.filter((d) => d.family === 'solid')
export const GENERATORS = SHAPE_DEFS.filter((d) => d.family === 'generator' && !d.imported)

export const SHAPE_LABEL = Object.fromEntries(SHAPE_DEFS.map((d) => [d.type, d.label]))
export const SHAPE_COLOR = Object.fromEntries(SHAPE_DEFS.map((d) => [d.type, d.color]))

export const defaultParams = (type) => defaultsOf(getShapeDef(type).params)
/** The parameters worth showing for what this shape currently holds. */
export const shownParams = (type, params) => visibleSpecs(getShapeDef(type).params, params)
export const normalizeParams = (type, raw) => normalize(getShapeDef(type).params, raw)
export const keyOfParams = (type, params) => type + paramsKey(getShapeDef(type).params, params)
