import { useEffect, useId, useState } from 'react'
import { SHAPE_COLOR, SHAPE_LABEL } from '../shapes'
import ExampleArt from './ExampleArt'
import { FollowIcon, LinkIcon, LockIcon, ShapeIcon, VariableIcon } from './icons'

/**
 * The pictures in the tour.
 *
 * Each one is a little scene drawn from a single number, `t`, which runs from
 * 0 to 1 and round again. Everything that moves is worked out from it, so a
 * picture is a pure function of where it is in its loop: nothing to set up,
 * nothing to tear down, and a frozen frame is just a fixed `t` — which is what
 * somebody who has asked their system for less motion gets.
 *
 * The blocks are drawn with a small isometric renderer of their own. A shape
 * here is a footprint and a height, and only the faces that look towards the
 * camera are drawn, which for anything convex is enough to need no sorting
 * at all. It is a long way short of the real plate, and that is the point:
 * these load instantly on a first visit, before the 3D side has been asked to
 * start.
 */

/* ---------------------------------------------------------------- time -- */

const calm = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** `t`, from 0 to 1 over `period` milliseconds, looping. `still` if motion is off. */
function useLoop(period, still) {
  const [t, setT] = useState(() => (calm() ? still : 0))
  useEffect(() => {
    if (calm()) return setT(still)
    let raf
    const start = performance.now()
    const tick = (now) => {
      setT(((now - start) / period) % 1)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [period, still])
  return t
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)
const ease = (x) => {
  const c = clamp01(x)
  return c * c * (3 - 2 * c)
}
/** 0 before `a`, 1 after `b`, eased between. */
const seg = (t, a, b) => ease((t - a) / (b - a))
/** Up over `a`→`b`, held, down over `c`→`d`. */
const span = (t, a, b, c, d) => seg(t, a, b) * (1 - seg(t, c, d))
const lerp = (a, b, k) => a + (b - a) * k
const fmt = (n) => {
  const r = Math.round(n * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

/** The key a shortcut is held with, named the way this keyboard names it. */
const MOD =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? '⌘' : 'Ctrl'

/** An id that is safe inside `url(#…)`. React's own carry colons. */
const useSvgId = () => useId().replace(/:/g, '')

/* ----------------------------------------------------------- isometric -- */

/**
 * Plate millimetres to picture pixels. X runs down to the right, Y down to the
 * left and Z straight up — the same corner of the plate the app opens on.
 */
const isoAt = (ox, oy, s) => (x, y, z = 0) => [ox + (x - y) * 0.866 * s, oy + (x + y) * 0.5 * s - z * s]

const pts2 = (list) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

/** A colour, darkened (k < 1) or lightened (k > 1). */
function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.round(k <= 1 ? c * k : c + (255 - c) * (k - 1))
  )
  return `rgb(${ch.join(',')})`
}

/** A flat-sided shape: a footprint lifted to a height. Convex footprints only. */
function Prism({ p, pts, z = 0, h, color, ghost = false, opacity = 1 }) {
  // Counter-clockwise, so every edge's outward side is the same side.
  let area = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    area += x1 * y2 - x2 * y1
  }
  const ring = area < 0 ? [...pts].reverse() : pts

  const sides = []
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const ex = b[0] - a[0]
    const ey = b[1] - a[1]
    const len = Math.hypot(ex, ey) || 1
    const nx = ey / len
    const ny = -ex / len
    // The camera sits out along +X +Y +Z, so a wall faces it when its normal
    // leans that way. The rest are behind the shape and never drawn.
    if (nx + ny <= 0) continue
    const k = 0.6 + 0.17 * (ny - nx)
    sides.push({ d: [p(a[0], a[1], z), p(b[0], b[1], z), p(b[0], b[1], z + h), p(a[0], a[1], z + h)], k })
  }
  const top = ring.map(([x, y]) => p(x, y, z + h))

  if (ghost) {
    return (
      <g opacity={opacity}>
        {sides.map((s, i) => (
          <polygon key={i} points={pts2(s.d)} fill="#9aa3b5" fillOpacity={0.14 + 0.08 * s.k} />
        ))}
        <polygon points={pts2(top)} fill="#c3cad9" fillOpacity="0.22" stroke="#c3cad9" strokeOpacity="0.7" strokeWidth="1.2" strokeDasharray="4 3" />
      </g>
    )
  }
  return (
    <g opacity={opacity}>
      {sides.map((s, i) => {
        const c = shade(color, s.k)
        // A hairline in the face's own colour closes the seams between thin
        // facets on a round shape.
        return <polygon key={i} points={pts2(s.d)} fill={c} stroke={c} strokeWidth="0.6" strokeLinejoin="round" />
      })}
      <polygon points={pts2(top)} fill={shade(color, 1.08)} stroke={shade(color, 1.08)} strokeWidth="0.6" strokeLinejoin="round" />
    </g>
  )
}

const box = (x, y, w, d) => [
  [x, y],
  [x + w, y],
  [x + w, y + d],
  [x, y + d],
]

const circle = (cx, cy, r, n = 40) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })

/** A footprint turned about its own middle. */
const turn = (pts, deg) => {
  const a = (deg * Math.PI) / 180
  const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length
  const cy = pts.reduce((s, q) => s + q[1], 0) / pts.length
  const c = Math.cos(a)
  const s = Math.sin(a)
  return pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c])
}

function Cone({ p, x, y, z = 0, r, h, color, opacity = 1 }) {
  const base = circle(x, y, r, 36)
  const apex = p(x, y, z + h)
  const faces = []
  for (let i = 0; i < base.length; i++) {
    const a = base[i]
    const b = base[(i + 1) % base.length]
    const mx = (a[0] + b[0]) / 2 - x
    const my = (a[1] + b[1]) / 2 - y
    const len = Math.hypot(mx, my) || 1
    const nx = (mx / len) * h
    const ny = (my / len) * h
    if (nx + ny + r <= 0) continue
    const k = 0.66 + (0.17 * (ny - nx)) / Math.hypot(h, r) + 0.14
    faces.push({ d: [p(a[0], a[1], z), p(b[0], b[1], z), apex], c: shade(color, k) })
  }
  return (
    <g opacity={opacity}>
      {faces.map((f, i) => (
        <polygon key={i} points={pts2(f.d)} fill={f.c} stroke={f.c} strokeWidth="0.6" strokeLinejoin="round" />
      ))}
    </g>
  )
}

function Ball({ p, x, y, z = 0, r, s, color, opacity = 1 }) {
  const id = useSvgId()
  const [cx, cy] = p(x, y, z + r)
  return (
    <g opacity={opacity}>
      <defs>
        <radialGradient id={id} cx="34%" cy="28%" r="75%">
          <stop offset="0%" stopColor={shade(color, 1.45)} />
          <stop offset="48%" stopColor={color} />
          <stop offset="100%" stopColor={shade(color, 0.5)} />
        </radialGradient>
      </defs>
      <circle cx={cx} cy={cy} r={r * s} fill={`url(#${id})`} />
    </g>
  )
}

/** A drop shadow under something lifted off the plate. */
function Shadow({ p, x, y, r, s, lift = 0 }) {
  const [cx, cy] = p(x, y, 0)
  const k = Math.max(0.25, 1 - lift / 60)
  return <ellipse cx={cx} cy={cy} rx={r * s * 1.22 * k} ry={r * s * 0.71 * k} fill="#000" opacity={0.35 * k} />
}

/** The build plate: a square of grid, every 10 mm, heavier every 20. */
function Plate({ p, half = 50, step = 10, opacity = 1 }) {
  const lines = []
  for (let v = -half; v <= half + 0.01; v += step) {
    const heavy = Math.round(v) % 20 === 0
    const stroke = heavy ? '#2b3242' : '#1f2532'
    lines.push(<line key={`a${v}`} x1={p(v, -half)[0]} y1={p(v, -half)[1]} x2={p(v, half)[0]} y2={p(v, half)[1]} stroke={stroke} />)
    lines.push(<line key={`b${v}`} x1={p(-half, v)[0]} y1={p(-half, v)[1]} x2={p(half, v)[0]} y2={p(half, v)[1]} stroke={stroke} />)
  }
  const edge = [p(-half, -half), p(half, -half), p(half, half), p(-half, half)]
  return (
    <g opacity={opacity}>
      <polygon points={pts2(edge)} fill="#151a23" />
      {lines}
      <polygon points={pts2(edge)} fill="none" stroke="#2f3747" strokeWidth="1.2" />
    </g>
  )
}

/** A readout pill — the measurement that rides along beside a block. */
function Pill({ x, y, text, tone = 'ink', opacity = 1 }) {
  const w = text.length * 7.4 + 16
  const fill = tone === 'accent' ? '#7c4dff' : '#0e1014'
  const stroke = tone === 'accent' ? '#9b79ff' : '#2c3242'
  return (
    <g opacity={opacity} transform={`translate(${x - w / 2} ${y - 11})`}>
      <rect width={w} height="22" rx="7" fill={fill} stroke={stroke} />
      <text x={w / 2} y="15" textAnchor="middle" className="tour-mono" fill="#e7eaf0">
        {text}
      </text>
    </g>
  )
}

/** A dimension line with its number standing on it. */
function Dim({ a, b, text, opacity = 1 }) {
  const mx = (a[0] + b[0]) / 2
  const my = (a[1] + b[1]) / 2
  return (
    <g opacity={opacity}>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="#c8b6ff" strokeWidth="1.4" />
      <circle cx={a[0]} cy={a[1]} r="2.4" fill="#c8b6ff" />
      <circle cx={b[0]} cy={b[1]} r="2.4" fill="#c8b6ff" />
      <Pill x={mx} y={my + 16} text={text} />
    </g>
  )
}

const Frame = ({ children, label }) => (
  <svg className="tour-svg" viewBox="0 0 400 260" role="img" aria-label={label}>
    {children}
  </svg>
)

/* --------------------------------------------------------------- scenes -- */

/** Blocks landing on an empty plate, one after another. */
export function HelloArt() {
  const t = useLoop(7000, 0.62)
  const s = 2
  const p = isoAt(200, 150, s)
  const out = 1 - seg(t, 0.9, 0.99)
  const drop = (a) => lerp(70, 0, seg(t, a, a + 0.1))
  const fade = (a) => seg(t, a, a + 0.04) * out

  return (
    <Frame label="Coloured blocks dropping onto a build plate marked out in millimetres">
      <Plate p={p} />
      <Shadow p={p} x={-20} y={0} r={11} s={s} lift={drop(0.04)} />
      <Prism p={p} pts={box(-30, -10, 20, 20)} z={drop(0.04)} h={20} color={SHAPE_COLOR.cube} opacity={fade(0.04)} />
      <Shadow p={p} x={15} y={-25} r={9} s={s} lift={drop(0.14)} />
      <Prism p={p} pts={circle(15, -25, 9)} z={drop(0.14)} h={26} color={SHAPE_COLOR.cylinder} opacity={fade(0.14)} />
      <Shadow p={p} x={-4} y={22} r={10} s={s} lift={drop(0.24)} />
      <Ball p={p} x={-4} y={22} z={drop(0.24)} r={10} s={s} color={SHAPE_COLOR.sphere} opacity={fade(0.24)} />
      <Shadow p={p} x={26} y={14} r={10} s={s} lift={drop(0.34)} />
      <Cone p={p} x={26} y={14} z={drop(0.34)} r={10} h={24} color={SHAPE_COLOR.cone} opacity={fade(0.34)} />
      <Dim a={p(-30, 14, 0)} b={p(-10, 14, 0)} text="20 mm" opacity={span(t, 0.5, 0.56, 0.88, 0.92)} />
    </Frame>
  )
}

const SOLID_TYPES = ['cube', 'sphere', 'cone', 'cylinder', 'pyramid', 'torus', 'wedge', 'pipe', 'star']
const GENERATOR_TYPES = ['gear', 'thread', 'spring', 'knot', 'text', 'sketch']

const SHAPE_FACTS = {
  cube: 'width · depth · height · rounded edges',
  sphere: 'radius · rings · part of a turn',
  cone: 'radius · height · rounded edges',
  cylinder: 'top and bottom radius · height',
  pyramid: 'three to sixteen sides',
  torus: 'radius · thickness',
  wedge: 'a slope, for stands and ramps',
  pipe: 'wall · bends round · round ends',
  star: 'points · inner radius · twist',
  gear: 'involute teeth · same tooth size meshes',
  thread: 'ISO metric · pitch · starts · hand',
  spring: 'coil radius · wire · turns',
  knot: 'a torus knot, p turns by q',
  text: 'fourteen typefaces · raised lettering',
  sketch: 'drawn on a board, then given thickness',
}

/** The shape rail, with each shape taking its turn in the light. */
export function ShapesArt() {
  const all = [...SOLID_TYPES, ...GENERATOR_TYPES]
  const t = useLoop(all.length * 1100, 9.5 / all.length)
  const on = all[Math.floor(t * all.length) % all.length]
  const tile = (type) => (
    <span key={type} className={`tour-shape${type === on ? ' on' : ''}`}>
      <ShapeIcon type={type} size={34} />
      <b>{SHAPE_LABEL[type]}</b>
    </span>
  )
  return (
    <div className="tour-shapes" role="img" aria-label="Every shape on the rail: nine solids and six generators">
      <div className="tour-shapes-group">
        <i>Solids you size</i>
        <div className="tour-shapes-grid">{SOLID_TYPES.map(tile)}</div>
      </div>
      <div className="tour-shapes-group">
        <i>Generators you specify</i>
        <div className="tour-shapes-grid">{GENERATOR_TYPES.map(tile)}</div>
      </div>
      <div className="tour-shapes-fact">
        <b>{SHAPE_LABEL[on]}</b>
        <span>{SHAPE_FACTS[on]}</span>
      </div>
    </div>
  )
}

/** One block, and the four handles on it taking their turns. */
export function HandlesArt() {
  const t = useLoop(9000, 0.6)
  const s = 2.3
  const p = isoAt(200, 150, s)

  const move = seg(t, 0.04, 0.18) * (1 - seg(t, 0.92, 1))
  const lift = span(t, 0.28, 0.38, 0.45, 0.5) * 16
  const grow = span(t, 0.54, 0.64, 0.7, 0.74) * 14
  const spin = seg(t, 0.78, 0.88) * 45 * (1 - seg(t, 0.92, 1))

  const x = -16 + move * 14
  const y = -14
  const w = 24 + grow
  const d = 24
  const h = 18
  const foot = turn(box(x, y, w, d), spin)
  const mid = [x + w / 2, y + d / 2]

  const phase = t < 0.24 ? 'move' : t < 0.52 ? 'lift' : t < 0.76 ? 'size' : 'turn'
  const hi = (k) => (phase === k ? 1 : 0.38)

  // The handles: a square at each bottom corner, a cone over the middle and
  // one ball on a stick per axis, each the colour of the axis it turns about.
  const corners = foot.map(([cx, cy]) => p(cx, cy, lift))
  const coneTip = p(mid[0], mid[1], lift + h + 20)
  const coneBase = p(mid[0], mid[1], lift + h + 10)
  const ball = p(mid[0] + 22, mid[1] - 22, lift + h + 6)

  const label = {
    move: ['Drag the block', 'slides it along the floor'],
    lift: ['Drag the cone', 'lifts it off the plate'],
    size: ['Drag a corner', 'resizes it, in millimetres'],
    turn: ['Swing a ball', 'turns it about one axis'],
  }[phase]

  return (
    <Frame label="A block being moved, lifted, resized and turned by its handles">
      <Plate p={p} />
      <Shadow p={p} x={mid[0]} y={mid[1]} r={16 + grow / 2} s={s} lift={lift} />
      <Prism p={p} pts={foot} z={lift} h={h} color="#7c4dff" />
      {corners.map(([cx, cy], i) => (
        <rect key={i} x={cx - 5} y={cy - 5} width="10" height="10" rx="2.5" fill="#fff" stroke="#7c4dff" strokeWidth="2" opacity={hi('size')} />
      ))}
      <line x1={coneBase[0]} y1={coneBase[1] + 12} x2={coneBase[0]} y2={coneBase[1]} stroke="#fff" strokeWidth="2" opacity={hi('lift')} />
      <path d={`M${coneTip[0]} ${coneTip[1]} L${coneBase[0] + 8} ${coneBase[1]} L${coneBase[0] - 8} ${coneBase[1]} Z`} fill="#fff" opacity={hi('lift')} />
      <line x1={p(mid[0], mid[1], lift + h)[0]} y1={p(mid[0], mid[1], lift + h)[1]} x2={ball[0]} y2={ball[1]} stroke="#2e7df6" strokeWidth="2" opacity={hi('turn')} />
      <circle cx={ball[0]} cy={ball[1]} r="7" fill="#2e7df6" stroke="#fff" strokeWidth="2" opacity={hi('turn')} />

      {phase === 'move' && <Pill x={coneTip[0]} y={coneTip[1] - 18} text={`X ${fmt(x + 16)} mm`} opacity={seg(t, 0.04, 0.08)} />}
      {phase === 'lift' && <Pill x={coneTip[0]} y={coneTip[1] - 18} text={`Z ${fmt(lift)} mm`} opacity={seg(t, 0.28, 0.32)} />}
      {phase === 'size' && <Dim a={p(x, y + d + 5, lift)} b={p(x + w, y + d + 5, lift)} text={`${fmt(w)} mm`} />}
      {phase === 'turn' && <Pill x={ball[0] + 28} y={ball[1] - 16} text={`${fmt(spin)}°`} tone="accent" />}

      <g transform="translate(16 222)">
        <rect width="272" height="26" rx="8" fill="#0e1014" stroke="#2c3242" />
        <text x="12" y="17.5" className="tour-cap">
          <tspan fill="#e7eaf0" fontWeight="800">{label[0]}</tspan>
          <tspan fill="#8a93a5"> {label[1]}</tspan>
        </text>
      </g>
    </Frame>
  )
}

/** Dragging a size and typing one land in the same number. */
export function NumbersArt() {
  const t = useLoop(9000, 0.86)
  const s = 2.2
  const p = isoAt(128, 140, s)

  // First the corner is dragged out from 20 to 30. Then a sum is typed into
  // the box, and the block jumps to what it works out to.
  const sum = '120 / 3'
  const typed = Math.round(seg(t, 0.46, 0.66) * sum.length)
  const settled = t > 0.72
  const width = settled ? lerp(30, 40, seg(t, 0.72, 0.78)) : lerp(20, 30, seg(t, 0.08, 0.32))
  const reset = 1 - seg(t, 0.94, 1)
  const w = lerp(20, width, reset)
  const typing = t > 0.42 && !settled

  return (
    <Frame label="A cube's width dragged from 20 to 30 millimetres, then typed as a sum">
      <Plate p={p} half={34} />
      <Prism p={p} pts={box(-14, -10, w, 20)} h={20} color={SHAPE_COLOR.cube} />
      <Dim a={p(-14, 15, 0)} b={p(-14 + w, 15, 0)} text={`${fmt(w)} mm`} opacity={t < 0.42 || settled ? 1 : 0.35} />

      <g transform="translate(234 52)">
        <rect width="152" height="156" rx="14" fill="#12151c" stroke="#222735" />
        <text x="14" y="26" className="tour-cap" fill="#8a93a5" fontWeight="800">CUBE</text>
        {[
          ['Width', typing ? sum.slice(0, typed) : `${fmt(w)}`, typing],
          ['Depth', '20', false],
          ['Height', '20', false],
        ].map(([name, value, live], i) => (
          <g key={name} transform={`translate(14 ${44 + i * 36})`}>
            <text y="18" className="tour-cap" fill="#c3cad9">{name}</text>
            <rect x="52" width="66" height="26" rx="7" fill="#1b1f29" stroke={live ? '#7c4dff' : '#262b36'} strokeWidth={live ? 1.6 : 1} />
            <text x="60" y="17.5" className="tour-mono" fill={live ? '#c8b6ff' : '#e7eaf0'}>
              {value}
              {live && Math.floor(t * 40) % 2 === 0 ? '|' : ''}
            </text>
            <text x="123" y="17.5" className="tour-mono" fill="#59627a">mm</text>
          </g>
        ))}
      </g>
      <Pill x={311} y={226} text={typing ? 'Enter works it out' : settled ? '120 / 3 = 40' : 'same number'} tone={typing || settled ? 'accent' : 'ink'} />
    </Frame>
  )
}

/** One variable, three blocks following it. */
export function VariablesArt() {
  const t = useLoop(6000, 0.75)
  const s = 1.8
  const p = isoAt(272, 150, s)
  const k = 0.5 - 0.5 * Math.cos(t * Math.PI * 2)
  const r = lerp(6, 11, k)
  const tubes = [-24, 0, 24].map((x, i) => ({ x, y: -x * 0.4, h: 14 + i * 8 }))

  return (
    <Frame label="A variable called wall being dragged, and three tubes changing size with it">
      <Plate p={p} half={40} />
      {tubes.map(({ x, y, h }) => (
        <g key={x}>
          <Shadow p={p} x={x} y={y} r={r} s={s} />
          <Prism p={p} pts={circle(x, y, r)} h={h} color={SHAPE_COLOR.cylinder} />
        </g>
      ))}
      {/* Drawn after every tube, so no tube stands in front of a chip. */}
      {tubes.map(({ x, y, h }) => {
        const [cx, cy] = p(x, y, h)
        return (
          <g key={x} transform={`translate(${cx - 9} ${cy - 30})`}>
            <rect width="18" height="18" rx="5" fill="#221b3c" stroke="#3c2a73" />
            <g transform="translate(2 2)">
              <LinkIcon size={14} stroke="#c8b6ff" />
            </g>
          </g>
        )
      })}

      <g transform="translate(14 66)">
        <rect width="148" height="128" rx="12" fill="#12151c" stroke="#222735" />
        <g transform="translate(12 12)">
          <VariableIcon size={18} stroke="#c8b6ff" />
        </g>
        <text x="36" y="26" className="tour-mono" fill="#e7eaf0">wall</text>
        <text x="136" y="26" textAnchor="end" className="tour-mono" fill="#c8b6ff">{fmt(r)} mm</text>
        <rect x="12" y="44" width="124" height="4" rx="2" fill="#262b36" />
        <rect x="12" y="44" width={124 * k} height="4" rx="2" fill="#7c4dff" />
        <circle cx={12 + 124 * k} cy="46" r="7" fill="#fff" stroke="#7c4dff" strokeWidth="2.5" />
        <line x1="12" y1="68" x2="136" y2="68" stroke="#222735" />
        <g transform="translate(12 78)">
          <VariableIcon size={18} stroke="#59627a" />
        </g>
        <text x="36" y="92" className="tour-mono" fill="#e7eaf0">gap</text>
        <text x="136" y="92" textAnchor="end" className="tour-mono" fill="#c8b6ff">{fmt(r * 2)} mm</text>
        <text x="12" y="114" className="tour-mono" fill="#59627a">= wall * 2</text>
      </g>
    </Frame>
  )
}

/** A hole sliding into a block, cutting, and being combined away. */
export function HolesArt() {
  const t = useLoop(8000, 0.82)
  const s = 2.4
  const p = isoAt(200, 140, s)
  const sink = lerp(34, -4, seg(t, 0.06, 0.32))
  const cut = seg(t, 0.36, 0.42) * (1 - seg(t, 0.94, 1))
  // Faded out by Combine, and back for the next time round.
  const ghost = t < 0.94 ? 1 - seg(t, 0.6, 0.68) : seg(t, 0.94, 1)
  const combined = t > 0.64 && t < 0.94

  const id = useSvgId()
  const [hx, hy] = p(0, 0, 18)

  return (
    <Frame label="A grey hole pushed into a yellow block cuts a round bore, and Combine leaves just the cut block">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#4a3a12" />
          <stop offset="70%" stopColor="#14110a" />
        </linearGradient>
      </defs>
      <Plate p={p} half={40} />
      <Prism p={p} pts={box(-20, -20, 40, 40)} h={18} color={SHAPE_COLOR.cube} />
      <ellipse cx={hx} cy={hy} rx={9 * s * 1.22} ry={9 * s * 0.71} fill={`url(#${id})`} opacity={cut} />
      <Prism p={p} pts={circle(0, 0, 9)} z={sink} h={30} ghost opacity={ghost} />

      <g transform="translate(16 18)">
        {['Make it a hole', 'It cuts', 'Combine'].map((name, i) => {
          const lit = (i === 0 && t < 0.36) || (i === 1 && t >= 0.36 && t < 0.6) || (i === 2 && t >= 0.6)
          return (
            <g key={name} transform={`translate(${i * 124} 0)`}>
              <rect width="116" height="28" rx="9" fill={lit ? '#221b3c' : '#12151c'} stroke={lit ? '#7c4dff' : '#222735'} />
              <text x="58" y="18.5" textAnchor="middle" className="tour-cap" fill={lit ? '#e7eaf0' : '#59627a'} fontWeight="800">
                {name}
              </text>
            </g>
          )
        })}
      </g>
      <Pill x={200} y={236} text={combined ? 'one solid, ready to print' : 'the grey ghost is the tool'} tone={combined ? 'accent' : 'ink'} />
    </Frame>
  )
}

/** Four small tools, each in its own little loop. */
export function ToolsArt() {
  const t = useLoop(5000, 0.55)
  const k = 0.5 - 0.5 * Math.cos(t * Math.PI * 2)

  const align = (
    <svg viewBox="0 0 160 100" className="tour-mini-svg" aria-hidden="true">
      <line x1="30" y1="12" x2="30" y2="88" stroke="#c8b6ff" strokeDasharray="3 3" />
      {[
        [18, 44, '#FFC93D'],
        [42, 70, '#FF5FA2'],
        [66, 56, '#16C1C1'],
      ].map(([y, wide, c], i) => (
        <rect key={i} x={lerp(30 + [24, 8, 40][i], 30, seg(k, 0.1 + i * 0.1, 0.5 + i * 0.1))} y={y} width={wide} height="16" rx="4" fill={c} />
      ))}
      {[30, 80, 130].map((x, i) => (
        <circle key={x} cx={x} cy="94" r="3.4" fill={i === 0 ? '#c8b6ff' : '#3c2a73'} />
      ))}
    </svg>
  )

  const flip = Math.cos(k * Math.PI)
  const mirror = (
    <svg viewBox="0 0 160 100" className="tour-mini-svg" aria-hidden="true">
      <line x1="80" y1="8" x2="80" y2="92" stroke="#c8b6ff" strokeDasharray="4 4" />
      <g transform={`translate(80 0) scale(${flip} 1) translate(-80 0)`}>
        <path d="M44 74 L76 74 L76 26 Z" fill={flip > 0 ? '#16C1C1' : '#0E8C8C'} />
        <rect x="44" y="74" width="32" height="8" rx="2" fill="#0B6E6E" />
      </g>
    </svg>
  )

  const shove = Math.sin(t * Math.PI * 4) * 4
  const lock = (
    <svg viewBox="0 0 160 100" className="tour-mini-svg" aria-hidden="true">
      <rect x="54" y="34" width="52" height="44" rx="6" fill="#FF8A3D" />
      <g transform="translate(68 4)">
        <LockIcon size={24} stroke="#e7eaf0" open={k < 0.3} />
      </g>
      <path d={`M${20 + shove} 56 h22 m-7 -7 l7 7 -7 7`} stroke="#59627a" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={k > 0.3 ? 1 : 0.3} />
      <path d={`M${140 - shove} 56 h-22 m7 -7 l-7 7 7 7`} stroke="#59627a" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" opacity={k > 0.3 ? 1 : 0.3} />
    </svg>
  )

  const reach = seg(k, 0.1, 0.8)
  const mx = lerp(26, 134, reach)
  const my = lerp(70, 30, reach)
  const measure = (
    <svg viewBox="0 0 160 100" className="tour-mini-svg" aria-hidden="true">
      <rect x="10" y="62" width="34" height="26" rx="4" fill="#2E7DF6" opacity="0.7" />
      <rect x="118" y="22" width="32" height="66" rx="4" fill="#35C46B" opacity="0.7" />
      <line x1="26" y1="70" x2={mx} y2={my} stroke="#fff" strokeWidth="2" />
      <circle cx="26" cy="70" r="4" fill="#fff" />
      <circle cx={mx} cy={my} r="4" fill="#fff" opacity={reach > 0.98 ? 1 : 0.5} />
      <rect x="54" y="30" width="54" height="20" rx="6" fill="#0e1014" stroke="#2c3242" />
      <text x="81" y="44" textAnchor="middle" className="tour-mono" fill="#e7eaf0">
        {fmt(reach * 57.4)}
      </text>
    </svg>
  )

  const tiles = [
    ['Align', 'Nine dots bring faces together', align],
    ['Mirror', 'Flip one block or a whole selection', mirror],
    ['Lock', 'Finished parts hold still', lock],
    ['Measure', 'Press two places, read the gap', measure],
  ]
  return (
    <div className="tour-tools" role="img" aria-label="Align, Mirror, Lock and Measure, each shown working">
      {tiles.map(([name, line, art]) => (
        <div key={name} className="tour-tool">
          {art}
          <b>{name}</b>
          <span>{line}</span>
        </div>
      ))}
    </div>
  )
}

/** A ball keeping its place on top of a tube that grows and shrinks. */
export function FollowArt() {
  const t = useLoop(6000, 0.3)
  const s = 2.3
  const p = isoAt(176, 168, s)
  const k = 0.5 - 0.5 * Math.cos(t * Math.PI * 2)
  const h = lerp(18, 44, k)
  const slide = lerp(-12, 10, k)
  const [sx, sy] = p(slide, -6, h)

  return (
    <Frame label="A ball following the top of a tube: the tube grows and the ball rides along on top">
      <Plate p={p} half={36} />
      <Shadow p={p} x={slide} y={-6} r={10} s={s} />
      <Prism p={p} pts={circle(slide, -6, 9)} h={h} color={SHAPE_COLOR.pipe} />
      <Ball p={p} x={slide} y={-6} z={h} r={7} s={s} color={SHAPE_COLOR.cone} />
      <path d={`M${sx + 6} ${sy - 4} L${sx + 18} ${sy} L${sx + 6} ${sy + 4} L${sx - 6} ${sy} Z`} fill="none" stroke="#c8b6ff" strokeWidth="1.4" opacity="0.8" />
      <line x1={sx + 20} y1={sy} x2="296" y2={sy} stroke="#c8b6ff" strokeDasharray="3 3" opacity="0.7" />
      <g transform={`translate(296 ${sy - 15})`}>
        <rect width="94" height="30" rx="9" fill="#221b3c" stroke="#3c2a73" />
        <g transform="translate(9 7)">
          <FollowIcon size={16} stroke="#c8b6ff" />
        </g>
        <text x="31" y="19.5" className="tour-cap" fill="#c8b6ff" fontWeight="800">the top</text>
      </g>
      <Pill x={296 + 47} y={sy + 32} text={`height ${fmt(h)}`} />
    </Frame>
  )
}

/** An outline drawn on the board, then lifted into a solid. */
export function DrawingArt() {
  const t = useLoop(8000, 0.9)
  const draw = seg(t, 0.03, 0.26)
  const lift = seg(t, 0.34, 0.52) * (1 - seg(t, 0.94, 1))
  const s = 2
  const p = isoAt(300, 150, s)

  // A key tag: a box with one end rounded, and a hole through the round end.
  const tag = [
    ...box(-22, -12, 26, 24).slice(0, 1),
    ...Array.from({ length: 17 }, (_, i) => {
      const a = -Math.PI / 2 + (i / 16) * Math.PI
      return [4 + 12 * Math.cos(a), 12 * Math.sin(a)]
    }),
    [-22, 12],
  ]
  const thick = lerp(0.4, 5, lift)
  const [hx, hy] = p(4, 0, thick)
  const path = 'M30 70 H86 A30 30 0 0 1 86 130 H30 Z'

  return (
    <Frame label="A key tag drawn as an outline on a millimetre board, then given a thickness and standing as a solid">
      <g transform="translate(14 30)">
        <rect width="162" height="170" rx="12" fill="#11141b" stroke="#222735" />
        {Array.from({ length: 15 }, (_, i) => (
          <line key={`v${i}`} x1={12 + i * 10} y1="12" x2={12 + i * 10} y2="158" stroke="#1b202b" />
        ))}
        {Array.from({ length: 15 }, (_, i) => (
          <line key={`h${i}`} x1="12" y1={12 + i * 10} x2="150" y2={12 + i * 10} stroke="#1b202b" />
        ))}
        <path d={path} fill="#16C1C1" fillOpacity={0.18 * seg(t, 0.26, 0.3)} stroke="#16C1C1" strokeWidth="2.4" strokeLinejoin="round" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - draw} />
        <circle cx="86" cy="100" r="9" fill="#11141b" stroke="#16C1C1" strokeWidth="2" opacity={seg(t, 0.24, 0.28)} />
        <text x="58" y="62" textAnchor="middle" className="tour-mono" fill="#c8b6ff" opacity={seg(t, 0.14, 0.18)}>56</text>
        <text x="132" y="104" textAnchor="middle" className="tour-mono" fill="#c8b6ff" opacity={seg(t, 0.22, 0.26)}>Ø18</text>
        <text x="81" y="152" textAnchor="middle" className="tour-cap" fill="#59627a" fontWeight="800">THE BOARD</text>
      </g>

      <path d="M190 116 h24 m-8 -8 l8 8 -8 8" stroke="#59627a" strokeWidth="2.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />

      <Plate p={p} half={28} opacity={0.9} />
      <Prism p={p} pts={tag} h={thick} color="#16C1C1" opacity={seg(t, 0.28, 0.34)} />
      <ellipse cx={hx} cy={hy} rx={4.5 * s * 1.22} ry={4.5 * s * 0.71} fill="#0b3f3f" opacity={seg(t, 0.28, 0.34)} />
      <Pill x={300} y={214} text={`thickness ${fmt(thick)} mm`} opacity={seg(t, 0.34, 0.4)} />
    </Frame>
  )
}

const FACES = [
  ['Nunito, system-ui, sans-serif', 900],
  ['Georgia, "Times New Roman", serif', 700],
  ['"JetBrains Mono", ui-monospace, monospace', 500],
  ['"Trebuchet MS", system-ui, sans-serif', 800],
]
const WORDS = ['Mia', 'Desk 3', 'Hello', 'Keys']

/** Raised lettering, changing word and face. */
export function WordsArt() {
  const id = useSvgId()
  const t = useLoop(8000, 0.1)
  const i = Math.floor(t * WORDS.length) % WORDS.length
  const local = (t * WORDS.length) % 1
  const rise = seg(local, 0.05, 0.3) * (1 - seg(local, 0.85, 1))
  const depth = Math.round(rise * 9)
  const [family, weight] = FACES[i]
  const style = { fontFamily: family, fontWeight: weight }

  return (
    <Frame label="Words standing up off a plate as raised letters, in several typefaces">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1f7a47" />
          <stop offset="1" stopColor="#14522f" />
        </linearGradient>
      </defs>
      <rect x="40" y="150" width="320" height="34" rx="8" fill={`url(#${id})`} />
      <path d="M40 158 L56 140 H376 L360 158 Z" fill="#35C46B" opacity="0.9" />
      {Array.from({ length: depth }, (_, k) => (
        <text key={k} x={200 + k * 0.9} y={136 + k * 0.9 - depth} textAnchor="middle" fontSize="72" style={style} fill="#1f7a47">
          {WORDS[i]}
        </text>
      ))}
      <text x="200" y={136 - depth} textAnchor="middle" fontSize="72" style={style} fill="#4fdd8b">
        {WORDS[i]}
      </text>
      <g transform="translate(22 22)">
        {['Aa', 'Aa', 'Aa', 'Aa'].map((a, k) => (
          <g key={k} transform={`translate(${k * 40} 0)`}>
            <rect width="34" height="30" rx="8" fill={k === i ? '#221b3c' : '#12151c'} stroke={k === i ? '#7c4dff' : '#222735'} />
            <text x="17" y="21" textAnchor="middle" fontSize="15" style={{ fontFamily: FACES[k][0], fontWeight: FACES[k][1] }} fill={k === i ? '#e7eaf0' : '#59627a'}>
              {a}
            </text>
          </g>
        ))}
        <text x="168" y="20" className="tour-cap" fill="#59627a" fontWeight="800">+ 10 more</text>
      </g>
      <Pill x={200} y={224} text={`letter height 15 · thickness ${fmt(rise * 4)}`} />
    </Frame>
  )
}

/** Files in from the left, files out to the right, and the plate between. */
export function FilesArt() {
  const t = useLoop(6000, 0.5)
  const ins = ['STL', 'OBJ', '3MF', 'SVG']
  const outs = [
    ['STL', 'for a printer'],
    ['GLB', 'keeps the colours'],
    ['.babycad', 'your build, as a file'],
  ]
  const s = 1.5
  const p = isoAt(200, 128, s)

  return (
    <Frame label="STL, OBJ, 3MF and SVG files flowing onto the plate, and STL, GLB and .babycad files flowing out">
      <Plate p={p} half={30} />
      <Prism p={p} pts={box(-12, -12, 18, 18)} h={18} color={SHAPE_COLOR.cube} />
      <Ball p={p} x={14} y={8} r={9} s={s} color={SHAPE_COLOR.sphere} />

      {ins.map((name, i) => {
        const k = ((t + i / ins.length) % 1)
        const x = lerp(18, 128, ease(k))
        const y = 54 + i * 40
        return (
          <g key={name} opacity={span(k, 0, 0.15, 0.8, 1)} transform={`translate(${x} ${lerp(y, 128, ease(k)) - 12})`}>
            <rect width="44" height="24" rx="7" fill="#1b1f29" stroke="#2c3242" />
            <text x="22" y="16.5" textAnchor="middle" className="tour-mono" fill="#c3cad9">{name}</text>
          </g>
        )
      })}

      {outs.map(([name, why], i) => {
        const y = 66 + i * 54
        const k = (t * 2 + i / 3) % 1
        return (
          <g key={name}>
            <line x1="266" y1="128" x2="292" y2={y} stroke="#2c3242" strokeDasharray="3 3" />
            <circle cx={lerp(266, 292, k)} cy={lerp(128, y, k)} r="2.5" fill="#c8b6ff" opacity={1 - k} />
            <g transform={`translate(296 ${y - 18})`}>
              <rect width="94" height="36" rx="9" fill="#12151c" stroke="#222735" />
              <text x="10" y="15" className="tour-mono" fill="#e7eaf0">{name}</text>
              <text x="10" y="28" className="tour-cap-sm" fill="#8a93a5">{why}</text>
            </g>
          </g>
        )
      })}
      <text x="200" y="236" textAnchor="middle" className="tour-cap" fill="#59627a" fontWeight="800">
        EVERYTHING STAYS ON YOUR DEVICE
      </text>
    </Frame>
  )
}

/** A block lifting out of one window and landing in another. */
export function ClipboardArt() {
  const t = useLoop(5000, 0.7)
  const k = seg(t, 0.2, 0.7)
  const x = lerp(95, 305, k)
  const y = 146 - Math.sin(k * Math.PI) * 84
  const landed = t > 0.7 && t < 0.95
  const win = (ox, title, lit) => (
    <g transform={`translate(${ox} 70)`}>
      <rect width="150" height="120" rx="12" fill="#12151c" stroke={lit ? '#7c4dff' : '#222735'} />
      <circle cx="14" cy="14" r="3.5" fill="#2c3242" />
      <circle cx="26" cy="14" r="3.5" fill="#2c3242" />
      <circle cx="38" cy="14" r="3.5" fill="#2c3242" />
      <text x="138" y="18" textAnchor="end" className="tour-cap-sm" fill="#59627a">{title}</text>
      <rect x="10" y="28" width="130" height="82" rx="8" fill="#151a23" />
    </g>
  )
  return (
    <Frame label="A block copied out of one browser window and pasted into another">
      {win(20, 'robot.babycad', t < 0.2)}
      {win(230, 'another window', landed)}
      <g transform={`translate(${x - 18} ${y - 18})`}>
        <path d="M18 0 L36 9 L18 18 L0 9 Z" fill="#FF8A73" />
        <path d="M0 9 L18 18 L18 36 L0 27 Z" fill="#FF5A47" />
        <path d="M18 18 L36 9 L36 27 L18 36 Z" fill="#B82E20" />
      </g>
      <g transform="translate(118 214)">
        {[
          [`${MOD} C`, t < 0.25],
          [`${MOD} V`, landed],
        ].map(([key, lit], i) => (
          <g key={key} transform={`translate(${i * 110} 0)`}>
            <rect width="64" height="30" rx="8" fill={lit ? '#7c4dff' : '#1b1f29'} stroke={lit ? '#9b79ff' : '#2c3242'} />
            <text x="32" y="20" textAnchor="middle" className="tour-mono" fill="#e7eaf0">{key}</text>
          </g>
        ))}
      </g>
    </Frame>
  )
}

/** The way the hands go: keys on a desk, fingers on glass. */
export function HandsArt({ touch }) {
  const t = useLoop(6000, 0.3)
  if (touch) {
    const k = 0.5 - 0.5 * Math.cos(t * Math.PI * 2)
    const pinch = lerp(18, 46, k)
    return (
      <Frame label="Gestures: one finger turns the view, two fingers pinch to zoom">
        <rect x="70" y="20" width="260" height="220" rx="28" fill="#12151c" stroke="#2c3242" strokeWidth="2" />
        <rect x="84" y="34" width="232" height="192" rx="18" fill="#151a23" />
        <path d={`M150 ${130 - 20 * Math.sin(t * Math.PI * 2)} a46 20 0 1 0 0.1 0`} fill="none" stroke="#2c3242" strokeDasharray="4 4" />
        <circle cx={150 + 40 * Math.cos(t * Math.PI * 2)} cy={130 + 14 * Math.sin(t * Math.PI * 2)} r="14" fill="#c8b6ff" opacity="0.5" />
        <text x="150" y="196" textAnchor="middle" className="tour-cap" fill="#8a93a5" fontWeight="800">one finger turns</text>
        <circle cx={260 - pinch / 2} cy={130 - pinch / 2} r="12" fill="#c8b6ff" opacity="0.5" />
        <circle cx={260 + pinch / 2} cy={130 + pinch / 2} r="12" fill="#c8b6ff" opacity="0.5" />
        <text x="260" y="196" textAnchor="middle" className="tour-cap" fill="#8a93a5" fontWeight="800">two fingers zoom</text>
      </Frame>
    )
  }
  const keys = [
    [`${MOD} Z`, 'undo'],
    [`${MOD} D`, 'copy here'],
    ['L', 'line up'],
    ['Alt', 'free move'],
    ['← →', 'nudge'],
    ['⇧ ←', 'ten steps'],
  ]
  const lit = Math.floor(t * keys.length)
  return (
    <Frame label="Keyboard shortcuts for undo, duplicate, align, free move and nudging">
      {keys.map(([cap, what], i) => {
        const col = i % 3
        const row = Math.floor(i / 3)
        const on = i === lit
        return (
          <g key={cap} transform={`translate(${30 + col * 118} ${40 + row * 96})`}>
            <rect y={on ? 4 : 0} width="104" height="58" rx="12" fill={on ? '#7c4dff' : '#1b1f29'} stroke={on ? '#9b79ff' : '#2c3242'} />
            {!on && <rect y="54" width="104" height="8" rx="4" fill="#0e1014" />}
            <text x="52" y={on ? 40 : 36} textAnchor="middle" className="tour-key" fill="#e7eaf0">{cap}</text>
            <text x="52" y="84" textAnchor="middle" className="tour-cap" fill={on ? '#c8b6ff' : '#59627a'} fontWeight="800">{what}</text>
          </g>
        )
      })}
    </Frame>
  )
}

/** The examples, waiting to be taken apart. */
export function ReadyArt() {
  return (
    <div className="tour-ready" aria-hidden="true">
      {['rocket', 'robot', 'gear-train', 'dice', 'key-tag', 'phone-stand'].map((id, i) => (
        <span key={id} className="tour-ready-card" style={{ animationDelay: `${i * 70}ms` }}>
          <ExampleArt id={id} />
        </span>
      ))}
    </div>
  )
}
