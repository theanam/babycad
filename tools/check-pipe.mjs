/**
 * A part-swept pipe's ends:  `node tools/check-pipe.mjs`
 *
 * A pipe swept less than the whole way round is a channel with two cut ends,
 * and `ends: 'round'` takes the wall's own thickness across each of them as a
 * half circle. It is eight more points on the loop the pipe is extruded from
 * rather than two more solids, which is the whole point — the ends follow the
 * radius and the wall for nothing — and it is also the risk: the two half
 * circles live on the same loop as the pipe, and a loop that crosses itself
 * triangulates into rubbish that looks passable on screen and is refused by a
 * slicer.
 *
 * They reach each other at *both* ends of the range, which is the part that
 * is easy to get half right: at a sliver of a sweep, obviously, and again at
 * a ring all but closed, where the gap left in the C is narrower than the
 * wall is thick. So:
 *
 *   closed        every edge shared by exactly two triangles, at every sweep
 *   no room       where the ends would cross, they stay flat instead
 *   full ring     a pipe swept the whole way round is untouched by any of it
 */
import { register } from 'node:module'

register('./resolve-extensionless.mjs', import.meta.url)

const { buildPipe } = await import('../src/shapes/builders/primitives.js')

let problems = 0
const fail = (message) => {
  console.log(`  BAD ${message}`)
  problems++
}
const ok = (message) => console.log(`  ok  ${message}`)

const pipe = (over) =>
  buildPipe({
    radius: 10,
    wall: 2.4,
    height: 20,
    sides: 48,
    sweep: 270,
    ends: 'flat',
    edge: 0,
    edgeStyle: 'round',
    ...over,
  })

const triangles = (g) => (g.getIndex()?.count ?? g.getAttribute('position').count) / 3

/**
 * Is the surface closed? Vertices are welded by position first, because the
 * extruder splits them at every crease — unwelded, a perfectly good solid
 * reads as nothing but open edges.
 */
function openEdges(geometry) {
  const position = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const at = (i) => (index ? index.getX(i) : i)
  const round = (n) => Math.round(n * 1e4) / 1e4

  const welded = new Map()
  const idOf = []
  for (let i = 0; i < position.count; i++) {
    const key = `${round(position.getX(i))},${round(position.getY(i))},${round(position.getZ(i))}`
    if (!welded.has(key)) welded.set(key, welded.size)
    idOf.push(welded.get(key))
  }

  const uses = new Map()
  for (let t = 0; t < triangles(geometry); t++) {
    const v = [idOf[at(t * 3)], idOf[at(t * 3 + 1)], idOf[at(t * 3 + 2)]]
    // A sliver with two corners in the same place has no edges worth counting.
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue
    for (let e = 0; e < 3; e++) {
      const key = [v[e], v[(e + 1) % 3]].sort((a, b) => a - b).join('|')
      uses.set(key, (uses.get(key) ?? 0) + 1)
    }
  }
  let open = 0
  let shared = 0
  for (const n of uses.values()) {
    if (n === 1) open++
    else if (n > 2) shared++
  }
  return { open, shared }
}

console.log('\na rounded end closes the channel…')
for (const sweep of [30, 60, 90, 180, 270, 300]) {
  const { open, shared } = openEdges(pipe({ sweep, ends: 'round' }))
  if (open || shared) fail(`swept ${sweep}° it is not closed — ${open} open, ${shared} over-shared`)
  else ok(`swept ${sweep}°`)
}

console.log('\nand it is actually there…')
{
  // The cap bulges half a wall past the end of the sweep. At 90° one end
  // points down −Y of the profile and the other down −X, so a quarter pipe
  // that reached only to the origin now reaches 1.2 mm past it both ways.
  const flat = pipe({ sweep: 90, ends: 'flat' })
  const round = pipe({ sweep: 90, ends: 'round' })
  flat.computeBoundingBox()
  round.computeBoundingBox()
  const half = 2.4 / 2
  const grew = (axis) => flat.boundingBox.min[axis] - round.boundingBox.min[axis]
  if (Math.abs(grew('x') - half) > 1e-6) fail(`the end at the sweep reaches ${grew('x')}, not ${half}`)
  else ok(`each end reaches ${half} mm past the cut, which is half the wall`)
  if (Math.abs(grew('z') - half) > 1e-6) fail(`the end at the start reaches ${grew('z')}, not ${half}`)
  else ok('both ends, not just the one at the far side of the sweep')
  if (triangles(round) <= triangles(flat)) fail('a rounded end added no triangles')
  else ok(`${triangles(round) - triangles(flat)} triangles more than the flat one`)
}

console.log('\nwhere the two ends would reach each other, they stay flat…')
for (const [what, over] of [
  ['a sliver of a sweep', { sweep: 10 }],
  ['a wall thicker than the gap it has to cross', { sweep: 20, wall: 8 }],
  ['a wall as deep as the pipe is wide', { sweep: 90, wall: 40 }],
  ['a ring all but closed', { sweep: 350 }],
]) {
  const rounded = pipe({ ...over, ends: 'round' })
  const flat = pipe({ ...over, ends: 'flat' })
  if (triangles(rounded) !== triangles(flat)) {
    fail(`${what}: rounded anyway — ${triangles(rounded)} triangles against ${triangles(flat)}`)
  } else {
    const { open, shared } = openEdges(rounded)
    if (open || shared) fail(`${what}: not closed — ${open} open, ${shared} over-shared`)
    else ok(what)
  }
}

console.log('\na pipe swept the whole way round has no ends to round…')
{
  const flat = pipe({ sweep: 360, ends: 'flat' })
  const round = pipe({ sweep: 360, ends: 'round' })
  if (triangles(flat) !== triangles(round)) {
    fail(`a full ring changed shape — ${triangles(flat)} against ${triangles(round)}`)
  } else {
    ok('a full ring is the same solid either way')
  }
  // And the rail does not offer the buttons. The value is kept all the same,
  // so winding the sweep back brings the ends back as they were set.
  const { shownParams } = await import('../src/shapes/index.js')
  const has = (sweep) =>
    shownParams('pipe', { sweep }).some((spec) => spec.key === 'ends')
  if (has(360)) fail('the rail offers Ends on a pipe that has none')
  else ok('the rail does not offer Ends on a full ring')
  if (!has(270)) fail('the rail hides Ends on a pipe that has them')
  else ok('and does offer them on a part-swept one')
}

console.log(problems ? `\n${problems} problem(s)` : '\nall clear')
process.exitCode = problems ? 1 : 0
