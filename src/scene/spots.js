/**
 * Named places on a block.
 *
 * A variable keeps two numbers agreeing with each other. Nothing keeps two
 * *places* agreeing: stand a cylinder at the open end of a half pipe and the
 * two agree exactly once, at the moment you put it there. Move the pipe's
 * wall in by a millimetre and the end of the wall moves with it while the
 * cylinder stays where it was put, because the cylinder's position is a
 * number in millimetres from the middle of the plate and has never heard of
 * the pipe.
 *
 * A spot is the missing half. It is a place on a block worked out *from the
 * block's own parameters* — the middle of its top face, one of its corners,
 * the end of a pipe's sweep — so it moves when the block is reshaped. Another
 * block can then be placed against one and stay against it; see
 * `scene/follow`, which is what does the placing.
 *
 *   { key, label, point, normal, up }
 *
 * `point` is in the block's own millimetres, before it is turned, stretched
 * or moved. `normal` points out of the block and `up` is a second direction
 * to hold the frame steady, because a point alone cannot say which way round
 * the thing standing on it should be.
 *
 * **Every block has spots.** Six faces, eight corners and the middle, worked
 * out from the box the shape measures — so this works for an imported model
 * and a drawing lifted into a solid, which have no named features to offer.
 * A shape may add its own on top by declaring `spots(params)` beside `build`,
 * and those come first because they are the interesting ones.
 *
 * **A spot can stop existing.** A pipe swept the whole way round has no ends.
 * That is not an error to guard against so much as a fact to handle: the
 * lookup returns null and `scene/follow` lets go, leaving the block exactly
 * where it was standing. Same rule as a variable that gets deleted — see
 * `freezeFormulasUsing` in `scene/variables` — for the same reason: removing
 * something must not silently move the build somebody already made.
 */
import * as THREE from 'three'
import { getShapeDef } from '../shapes'
import { measure } from '../shapes/geometryCache'

/* --------------------------------------------------------- the generic -- */

/**
 * The six faces and eight corners of the shape's own box, plus its middle.
 *
 * Read off `measure`, which is the geometry's bounding box, so they are where
 * the block actually reaches rather than where its parameters suggest: a
 * shape whose builder does not centre it on the origin still gets its faces
 * in the right places, and a gear's box is the box round its teeth.
 *
 * Plain words rather than the rail's axis letters. "Follows the cube's top"
 * is a sentence; "follows the cube's +Z" is a coordinate, and a coordinate is
 * the thing this exists to stop people having to think in.
 */
const FACES = [
  { key: 'top', label: 'top', axis: 1, sign: 1 },
  { key: 'bottom', label: 'bottom', axis: 1, sign: -1 },
  { key: 'right', label: 'right side', axis: 0, sign: 1 },
  { key: 'left', label: 'left side', axis: 0, sign: -1 },
  { key: 'front', label: 'front', axis: 2, sign: 1 },
  { key: 'back', label: 'back', axis: 2, sign: -1 },
]

const SIGNS = [-1, 1]

function boxSpots(type, params) {
  const { min, max } = measure(type, params)
  const lo = [min.x, min.y, min.z]
  const hi = [max.x, max.y, max.z]
  const mid = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2)

  const out = []
  for (const face of FACES) {
    const point = [...mid]
    point[face.axis] = face.sign > 0 ? hi[face.axis] : lo[face.axis]
    const normal = [0, 0, 0]
    normal[face.axis] = face.sign
    out.push({ key: face.key, label: face.label, point, normal, up: steadyUp(normal) })
  }
  for (const x of SIGNS) {
    for (const y of SIGNS) {
      for (const z of SIGNS) {
        // All eight read "corner". They are told apart by where they are, not
        // by what they are called, and eight names nobody can keep straight
        // would be eight names nobody reads.
        out.push({
          key: `corner${x > 0 ? 'r' : 'l'}${y > 0 ? 't' : 'b'}${z > 0 ? 'f' : 'k'}`,
          label: 'corner',
          point: [x > 0 ? hi[0] : lo[0], y > 0 ? hi[1] : lo[1], z > 0 ? hi[2] : lo[2]],
          normal: unit([x, y, z]),
          up: [0, 1, 0],
        })
      }
    }
  }
  out.push({ key: 'middle', label: 'middle', point: mid, normal: [0, 1, 0], up: [0, 0, 1] })
  return out
}

/**
 * A second direction, square to the normal, so the frame does not spin.
 *
 * Up, unless the spot already points up or down and there is no up left to
 * use — then forward. Which one is picked matters not at all on its own; what
 * matters is that the same spot picks the same one every time, or a block
 * standing on it would turn on the spot whenever anything was recomputed.
 */
const steadyUp = (normal) => (Math.abs(normal[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0])

const unit = ([x, y, z]) => {
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

/* ---------------------------------------------------------- the lookup -- */

/** Every named place on a block, the shape's own ones first. */
export function spotsOf(type, params) {
  const own = getShapeDef(type).spots?.(params) ?? []
  return [...own, ...boxSpots(type, params)]
}

/**
 * One place by name, or null if the shape no longer has it.
 *
 * The shape's own spots are asked first and are cheap — arithmetic on the
 * parameters. Falling through to the box costs a geometry build, which is
 * cached but is still the expensive half, so a pipe's end never pays for it.
 */
export function spotOf(type, params, key) {
  const own = getShapeDef(type).spots?.(params)
  const mine = own?.find((s) => s.key === key)
  if (mine) return mine
  return boxSpots(type, params).find((s) => s.key === key) ?? null
}

/* ----------------------------------------------------------- in the world -- */

const _q = new THREE.Quaternion()
const _e = new THREE.Euler()
const _x = new THREE.Vector3()
const _y = new THREE.Vector3()
const _z = new THREE.Vector3()
const _at = new THREE.Vector3()
const _m = new THREE.Matrix4()

/**
 * The turn a spot's frame carries, as a quaternion: `normal` is its Z and
 * `up`, squared off against the normal, is its Y.
 */
function frameQuat(spot, target) {
  _z.fromArray(spot.normal).normalize()
  _y.fromArray(spot.up)
  // Square `up` off against the normal. A caller that hands over two
  // directions that happen to be parallel would otherwise get a basis with no
  // width, and a NaN in a quaternion takes the whole renderer with it.
  _y.addScaledVector(_z, -_y.dot(_z))
  if (_y.lengthSq() < 1e-9) {
    _y.set(0, 1, 0)
    if (Math.abs(_z.y) > 0.9) _y.set(0, 0, 1)
    _y.addScaledVector(_z, -_y.dot(_z))
  }
  _y.normalize()
  _x.crossVectors(_y, _z).normalize()
  _m.makeBasis(_x, _y, _z)
  return target.setFromRotationMatrix(_m)
}

/**
 * Where a spot is, and which way it faces, once the block has been turned,
 * stretched and moved into place.
 *
 * The block's stretch moves the *point* — a cube stretched twice as wide
 * really does have its right face twice as far out — but is left out of the
 * frame, so a block standing on that face is placed further along and is not
 * itself stretched. A stretch that is different on each axis skews the
 * directions a little, which nothing here corrects for: it would mean a
 * non-uniform frame, and a block standing in one would come out sheared.
 */
export function worldSpot(object, key) {
  const spot = spotOf(object.type, object.params, key)
  return spot ? placeSpot(object, spot) : null
}

/** Every spot on a block, in world millimetres. */
export function worldSpots(object) {
  return spotsOf(object.type, object.params).map((spot) => placeSpot(object, spot))
}

function placeSpot(object, spot) {
  const turn = new THREE.Quaternion().setFromEuler(_e.fromArray(object.rotation))
  const origin = new THREE.Vector3(
    spot.point[0] * object.scale[0],
    spot.point[1] * object.scale[1],
    spot.point[2] * object.scale[2]
  )
    .applyQuaternion(turn)
    .add(_at.fromArray(object.position))
  return {
    key: spot.key,
    label: spot.label,
    origin,
    quat: turn.clone().multiply(frameQuat(spot, _q)),
  }
}

/**
 * The spot on this block nearest a point in the world.
 *
 * What picks the spot when somebody says "follow that" and means the place
 * their block is already standing. Nothing is offered when the block has no
 * spots at all, which cannot happen for a shape that builds anything but can
 * for one that builds nothing.
 */
export function nearestSpot(object, point) {
  let best = null
  let closest = Infinity
  for (const spot of worldSpots(object)) {
    const d = spot.origin.distanceToSquared(point)
    if (d < closest) {
      closest = d
      best = spot
    }
  }
  return best
}
