/**
 * Blocks that follow other blocks.
 *
 * A variable keeps two numbers agreeing. This keeps two *places* agreeing,
 * which is the half that was missing: a cap standing at the open end of a
 * half pipe agrees with it exactly once, and then the wall is moved in a
 * millimetre and the cap is left standing in mid air.
 *
 * A block that follows records where it is against a named place on another
 * block — a spot, see `scene/spots` — rather than where it is on the plate:
 *
 *   { to, spot, offset, turn }
 *
 * `offset` is in the spot's own frame and `turn` is relative to it, so both
 * are the answer to "how is this block standing against that place", which is
 * the thing somebody meant and the thing that survives the pipe being
 * reshaped. `position` and `rotation` still hold the plain millimetres the
 * block is at, worked out from all of it — exactly as `params` holds the
 * resolved number behind a variable. The renderer, the cache key, the cutter
 * and both exporters never learn any of this exists.
 *
 * **It resolves, it does not solve.** One block follows at most one other, in
 * one direction. There is no "the cap is 2 mm from the end *and* the end is
 * 2 mm from the cap", no over-constrained anything, and nothing iterates to a
 * fixed point: the order is worked out first and then each block is placed
 * once. That restriction is what makes this a file rather than a project, and
 * for things built out of blocks it costs almost nothing, because assemblies
 * of that kind really are trees.
 *
 * **Loops.** Guarded the same way sums are in `scene/variables`, and for the
 * same reasons. `wouldLoop` is asked before a follow is stored, so the answer
 * can be "no, and here is why" while somebody is still looking at what they
 * did. And if one ever turns up anyway — a hand-edited file, a bug of mine —
 * `orderOf` works out what cannot be ordered, and those blocks let go and
 * stay where they are standing. A wrong link rather than a hung tab.
 *
 * **Letting go.** Three things end a follow, and all three leave the block
 * exactly where it is standing: the block it followed is deleted, the spot
 * stops existing (a pipe wound round to a full turn has no ends), or it was
 * caught in a loop. That is the rule `freezeFormulasUsing` already follows
 * for variables — taking something away must never silently move a build
 * somebody already made.
 */
import * as THREE from 'three'
import { worldSpot } from './spots'

/* ------------------------------------------------------------- ordering -- */

/**
 * An order to place blocks in, plus whatever could not be ordered.
 *
 * Kahn's algorithm, the same as `orderOf` in `scene/variables`: repeatedly
 * take something that is waiting on nothing. What is never taken is what is
 * waiting on something that is waiting on it. Nothing recurses, so a nest a
 * thousand deep costs a thousand steps rather than a thousand stack frames.
 */
export function orderOf(objects) {
  const here = new Set(objects.map((o) => o.id))
  const waiting = new Map()
  const feeds = new Map(objects.map((o) => [o.id, []]))
  for (const o of objects) {
    // A follow pointing at a block that is not here waits on nothing: it is
    // already broken, and it is `settleFollowers` that lets it go.
    const on = o.follows && here.has(o.follows.to) ? o.follows.to : null
    waiting.set(o.id, on ? 1 : 0)
    if (on) feeds.get(on).push(o.id)
  }
  const ready = objects.filter((o) => waiting.get(o.id) === 0).map((o) => o.id)
  const order = []
  while (ready.length) {
    const id = ready.shift()
    order.push(id)
    for (const next of feeds.get(id)) {
      waiting.set(next, waiting.get(next) - 1)
      if (waiting.get(next) === 0) ready.push(next)
    }
  }
  const placed = new Set(order)
  return { order, looping: new Set(objects.filter((o) => !placed.has(o.id)).map((o) => o.id)) }
}

/** Would making this block follow that one leave it waiting on itself? */
export function wouldLoop(objects, id, toId) {
  if (id === toId) return true
  const byId = new Map(objects.map((o) => [o.id, o]))
  let at = byId.get(toId)
  let guard = 0
  while (at?.follows && guard++ < 1024) {
    if (at.follows.to === id) return true
    at = byId.get(at.follows.to)
  }
  return false
}

/**
 * Everything that follows these blocks, however far down the chain.
 *
 * What a drag picks up along with what was grabbed: a thing meant to travel
 * with a block should travel with it while the block is moving, not catch up
 * when it lands.
 */
export function followersOf(objects, ids) {
  const want = new Set(ids)
  const out = []
  // One pass per level rather than a recursion, and it stops as soon as a
  // pass adds nothing — so the cost is the depth of the deepest chain.
  for (let pass = 0; pass < 64; pass++) {
    let added = false
    for (const o of objects) {
      if (want.has(o.id) || !o.follows) continue
      if (!want.has(o.follows.to)) continue
      want.add(o.id)
      out.push(o)
      added = true
    }
    if (!added) break
  }
  return out
}

/* ------------------------------------------------------------- placing -- */

const _q = new THREE.Quaternion()
const _e = new THREE.Euler()
const _v = new THREE.Vector3()

const round = (n) => {
  const v = Math.round(n * 1e6) / 1e6
  return Object.is(v, -0) ? 0 : v
}
const triple = (v) => [round(v.x), round(v.y), round(v.z)]
const same = (a, b) =>
  Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6

/** How a block is standing against a spot, in the spot's own frame. */
function standingAt(object, spot) {
  const inverse = spot.quat.clone().invert()
  const offset = triple(_v.fromArray(object.position).sub(spot.origin).applyQuaternion(inverse))
  _q.setFromEuler(_e.fromArray(object.rotation)).premultiply(inverse)
  _e.setFromQuaternion(_q)
  return { offset, turn: [round(_e.x), round(_e.y), round(_e.z)] }
}

/** Where a block standing that way against that spot actually is. */
function standsAt(follows, spot) {
  const position = triple(_v.fromArray(follows.offset).applyQuaternion(spot.quat).add(spot.origin))
  _q.setFromEuler(_e.fromArray(follows.turn)).premultiply(spot.quat)
  _e.setFromQuaternion(_q)
  return { position, rotation: [round(_e.x), round(_e.y), round(_e.z)] }
}

/**
 * The record that makes a block follow a spot on another block, written from
 * where the block is standing right now — so making it follow never moves it.
 */
export function followRecord(object, parent, spotKey) {
  const spot = worldSpot(parent, spotKey)
  if (!spot) return null
  return { to: parent.id, spot: spotKey, ...standingAt(object, spot) }
}

const letGo = (object) => ({ ...object, follows: null })

/**
 * Put every follower where the thing it follows says it should be.
 *
 * Runs on every write to `objects` — see `scene/sceneStore` — which is the
 * whole consistency story. Commands do not have to know about any of this:
 * an undo puts the pipe back and the caps are worked out again from it, so a
 * command that patches only the blocks it changed still lands a build that
 * agrees with itself.
 *
 * `keep` names the blocks somebody is moving *by hand*. Those do not get
 * dragged back onto their spot; instead the record is rewritten to say how
 * they are standing against it now. That is the difference between nudging a
 * cap round the end of a pipe and the cap refusing to be nudged.
 *
 * Returns the array it was given, unchanged, when nothing moved — so callers
 * can compare by identity, and a build with no followers in it pays nothing.
 */
export function settleFollowers(objects, keep = null) {
  if (!objects.some((o) => o.follows)) return objects

  const current = new Map(objects.map((o) => [o.id, o]))
  const { order, looping } = orderOf(objects)
  let moved = false

  const replace = (id, next) => {
    current.set(id, next)
    moved = true
  }

  for (const id of order) {
    const object = current.get(id)
    if (!object.follows) continue

    // The parent is read back out of `current`, not out of `objects`: the
    // order guarantees it has already been placed, and a chain of three has
    // to build on the settled second one rather than the stale one.
    const parent = current.get(object.follows.to)
    const spot = parent && worldSpot(parent, object.follows.spot)
    if (!spot) {
      replace(id, letGo(object))
      continue
    }

    if (keep?.has(id)) {
      const standing = standingAt(object, spot)
      if (same(standing.offset, object.follows.offset) && same(standing.turn, object.follows.turn)) {
        continue
      }
      replace(id, { ...object, follows: { ...object.follows, ...standing } })
      continue
    }

    const at = standsAt(object.follows, spot)
    if (same(at.position, object.position) && same(at.rotation, object.rotation)) continue
    replace(id, { ...object, position: at.position, rotation: at.rotation })
  }

  // Whatever could not be ordered is exactly what is caught in a loop. It
  // lets go and stays put, which costs one wrong link on a file that should
  // never have held one.
  for (const id of looping) {
    const object = current.get(id)
    if (object?.follows) replace(id, letGo(object))
  }

  return moved ? objects.map((o) => current.get(o.id)) : objects
}
