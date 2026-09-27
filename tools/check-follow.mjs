/**
 * Blocks that follow blocks:  `node tools/check-follow.mjs`
 *
 * The case this exists for is the one people hit first. Make a half pipe,
 * stand a cylinder at each open end, and you have a C with rounded ends —
 * until the wall moves in a millimetre, at which point the pipe's ends move
 * and the two cylinders do not. What follows checks that they do.
 *
 *   never moves on the way in    taking hold is a promise about the future,
 *                                not a rearrangement
 *   follows a reshape            the pipe's radius, wall and sweep all move
 *                                the end, and the cap goes with it
 *   follows a move and a turn    including down a chain of three
 *   nudging rewrites the hold    a cap pushed along the end stays pushed
 *   lets go, never moves         parent deleted, spot gone, loop — the block
 *                                stays exactly where it was standing
 *   refused on the way in        a loop is not stored in the first place
 *   undo puts back both          the link and everything downstream of it
 *   out to a file and back       a build reopens standing where it stood
 */
import { register } from 'node:module'

register('./resolve-extensionless.mjs', import.meta.url)

const THREE = await import('three')
const { useScene, makeObject } = await import('../src/scene/sceneStore.js')
const { followRecord, settleFollowers, wouldLoop, followersOf } = await import(
  '../src/scene/follow.js'
)
const { spotsOf, worldSpot } = await import('../src/scene/spots.js')
const { meshes } = await import('../src/scene/meshRegistry.js')
const { buildGeometry } = await import('../src/shapes/geometryCache.js')
const { migrate } = await import('../src/io/persistence.js')

let problems = 0
const fail = (message) => {
  console.log(`  BAD ${message}`)
  problems++
}
const ok = (message) => console.log(`  ok  ${message}`)

const store = () => useScene.getState()
const reset = () =>
  useScene.setState({ objects: [], groups: [], variables: [], selectedIds: [], past: [], future: [] })

const at = (id) => store().objects.find((o) => o.id === id)
const place = (id) => at(id).position
const show = (v) => (Array.isArray(v) ? v : v.toArray()).map((n) => n.toFixed(2)).join(', ')
// A millimetre-scale build settled through two quaternions: a thousandth of a
// millimetre apart is the same place, and holding it tighter than that would
// be checking the floating-point unit rather than the feature.
const near = (a, b, slack = 1e-3) => {
  const x = Array.isArray(a) ? a : a.toArray()
  const y = Array.isArray(b) ? b : b.toArray()
  return x.length === y.length && x.every((n, i) => Math.abs(n - y[i]) < slack)
}

/**
 * Put every block in the scene into the mesh registry, the way the viewport
 * does. `followNearest` measures against the live meshes, because it takes
 * hold of whatever the yard's own gap line is pointing at, so without this
 * there is nothing on the plate as far as it can tell.
 */
function showAll() {
  meshes.clear()
  for (const o of store().objects) {
    const mesh = new THREE.Mesh(buildGeometry(o.type, o.params))
    mesh.position.set(...o.position)
    mesh.rotation.set(...o.rotation)
    mesh.scale.set(...o.scale)
    mesh.updateMatrixWorld()
    meshes.set(o.id, mesh)
  }
}

/** Drop a block in, without going through the tray. */
function put(type, params, position) {
  const object = makeObject(type, position, undefined, params)
  useScene.setState((st) => ({ objects: [...st.objects, object] }))
  return object.id
}

/** Take hold of a named place, without going through the nearest-block pick. */
function follow(id, anchorId, spotKey) {
  const record = followRecord(at(id), at(anchorId), spotKey)
  if (!record) throw new Error(`the ${at(anchorId).type} has no ${spotKey}`)
  useScene.setState((st) => ({
    objects: settleFollowers(st.objects.map((o) => (o.id === id ? { ...o, follows: record } : o))),
  }))
  return record
}

/** Reshape one block through the store, the way the rail's fields do. */
const reshape = (id, patch) => store().setParams({ [id]: patch }, 'shape')

/* ------------------------------------------------- the C with round ends -- */

console.log('\na cap standing at the end of a half pipe…')
{
  reset()
  const pipe = put('pipe', { radius: 30, wall: 6, height: 20, sweep: 270 }, [0, 10, 0])
  const end = worldSpot(at(pipe), 'endB')
  const cap = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 20 }, end.origin.toArray())

  const before = [...place(cap)]
  follow(cap, pipe, 'endB')
  if (!near(place(cap), before)) fail(`taking hold moved it: ${show(before)} → ${show(place(cap))}`)
  else ok('taking hold does not move it')

  /** Is the cap still sitting exactly on the pipe's end? */
  const onTheEnd = () => near(place(cap), worldSpot(at(pipe), 'endB').origin)

  // The end of the wall is at the middle radius, so pulling the wall in moves
  // it out by half of what the wall lost.
  reshape(pipe, { wall: 10 })
  if (!onTheEnd()) {
    fail(`a thicker wall left the cap at ${show(place(cap))}, not ${show(worldSpot(at(pipe), 'endB').origin)}`)
  } else ok('a thicker wall takes the cap with it')

  reshape(pipe, { radius: 44 })
  if (!onTheEnd()) fail(`a bigger radius left the cap at ${show(place(cap))}`)
  else ok('a bigger radius takes the cap with it')

  reshape(pipe, { sweep: 200 })
  if (!onTheEnd()) fail(`a shorter sweep left the cap at ${show(place(cap))}`)
  else ok('a shorter sweep swings the cap round to the new end')

  // Turned too, not only moved: the cap took the end's facing when it took
  // hold, and the end faces 70° further round at 200° than it did at 270°.
  const swung = Math.abs(at(cap).rotation[1] * (180 / Math.PI))
  if (Math.abs(swung - 70) > 0.5) fail(`the cap turned ${swung.toFixed(1)}°, not 70°`)
  else ok('and swings round to face the way the new end faces')
}

/* -------------------------------------------------- moving and turning -- */

console.log('\nmoving what is followed moves what follows it…')
{
  reset()
  const base = put('cube', { width: 20, height: 20, depth: 20 }, [0, 10, 0])
  const peg = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 10 }, [0, 25, 0])
  follow(peg, base, 'top')

  store().setSelection([base])
  store().transformSelection(
    (o) => ({ position: [o.position[0] + 40, o.position[1], o.position[2]], rotation: o.rotation, scale: o.scale }),
    'move'
  )
  if (!near(place(peg), [40, 25, 0])) fail(`the peg is at ${show(place(peg))}, not 40, 25, 0`)
  else ok('a move carries it')

  store().transformSelection(
    (o) => ({ position: o.position, rotation: [0, 0, Math.PI / 2], scale: o.scale }),
    'turn'
  )
  // A quarter turn about the up-the-screen axis lays the cube on its side:
  // the top face it was standing on now points along −X, and the peg has gone
  // round with it — 10 mm out to the face, then 5 mm clear of it.
  if (!near(place(peg), [25, 10, 0])) fail(`a turn put the peg at ${show(place(peg))}`)
  else ok('a turn swings it round with the face it is standing on')

  // Down a chain: a hat on the peg.
  const hat = put('cone', { radius: 3, height: 6 }, [...place(peg)])
  follow(hat, peg, 'top')
  const was = [...place(hat)]
  store().setSelection([base])
  store().transformSelection(
    (o) => ({ position: [o.position[0], o.position[1] + 7, o.position[2]], rotation: o.rotation, scale: o.scale }),
    'move'
  )
  if (!near(place(hat), [was[0], was[1] + 7, was[2]])) {
    fail(`the chain did not carry: the hat is at ${show(place(hat))}, not ${show([was[0], was[1] + 7, was[2]])}`)
  } else ok('and everything further down the chain goes too')

  if (followersOf(store().objects, [base]).length !== 2) {
    fail('a drag would not pick up the whole chain')
  } else ok('a drag picks up the whole chain, not just the first link')
}

console.log('\nand it keeps up while a slider is still being dragged…')
{
  reset()
  const base = put('cube', { width: 20, height: 20, depth: 20 }, [0, 10, 0])
  const peg = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 10 }, [0, 25, 0])
  follow(peg, base, 'top')

  // `stageParams` is the live half of a slider drag: the geometry rebuilds
  // every frame and nothing lands on the undo stack until it is let go. A
  // follower that only caught up on release would sit still for the whole
  // drag, which is the one moment somebody is watching it.
  store().stageParams({ [base]: { height: 40 } })
  if (!near(place(peg), [0, 45, 0])) fail(`mid-drag the peg is at ${show(place(peg))}, not 0, 45, 0`)
  else ok('a slider still being dragged carries it every frame')

  // And a stretch, which the rail writes into the shape's own millimetres.
  store().setSelection([base])
  store().transformSelection(
    (o) => ({ position: o.position, rotation: o.rotation, scale: [1, 2, 1] }),
    'resize'
  )
  const top = worldSpot(at(base), 'top').origin
  if (!near(place(peg), [top.x, top.y + 5, top.z])) {
    fail(`a stretch left the peg at ${show(place(peg))}, with the top at ${show(top)}`)
  } else ok('and so does stretching the block it stands on')
}

/* ------------------------------------------------ nudging what follows -- */

console.log('\nnudging what follows rewrites how it stands, not where it is…')
{
  reset()
  const base = put('cube', { width: 20, height: 20, depth: 20 }, [0, 10, 0])
  const peg = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 10 }, [0, 25, 0])
  follow(peg, base, 'top')

  store().setSelection([peg])
  store().transformSelection(
    (o) => ({ position: [o.position[0] + 6, o.position[1], o.position[2]], rotation: o.rotation, scale: o.scale }),
    'move'
  )
  if (!near(place(peg), [6, 25, 0])) fail(`the nudge did not take: ${show(place(peg))}`)
  else ok('the nudge takes')
  if (!at(peg).follows) fail('the nudge broke the link')
  else ok('and does not break the link')

  store().setSelection([base])
  store().transformSelection(
    (o) => ({ position: [o.position[0] + 10, o.position[1], o.position[2]], rotation: o.rotation, scale: o.scale }),
    'move'
  )
  if (!near(place(peg), [16, 25, 0])) fail(`the nudge was forgotten: ${show(place(peg))}`)
  else ok('and the nudge is kept when the block it follows moves again')
}

/* ---------------------------------------------------------- letting go -- */

console.log('\nletting go never moves anything…')
{
  reset()
  const base = put('cube', {}, [0, 10, 0])
  const peg = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 10 }, [0, 25, 0])
  follow(peg, base, 'top')
  const stood = [...place(peg)]

  store().setSelection([base])
  store().deleteSelection()
  if (at(peg).follows) fail('the peg is still following a block that is gone')
  else if (!near(place(peg), stood)) fail(`deleting moved the peg to ${show(place(peg))}`)
  else ok('the block it followed is deleted — it stays where it was standing')

  store().undo()
  if (!at(peg)?.follows) fail('undoing the delete did not give the link back')
  else ok('and undoing the delete gives the link back')
}

console.log('\na spot that stops existing lets go where it stands…')
{
  reset()
  const pipe = put('pipe', { radius: 30, wall: 6, height: 20, sweep: 270 }, [0, 10, 0])
  const end = worldSpot(at(pipe), 'endB')
  const cap = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 20 }, end.origin.toArray())
  follow(cap, pipe, 'endB')
  const stood = [...place(cap)]

  // Wound the whole way round, the pipe is a ring and has no ends at all.
  reshape(pipe, { sweep: 360 })
  if (spotsOf('pipe', at(pipe).params).some((s) => s.key === 'endB')) {
    fail('a full ring still offers an end')
  } else ok('a pipe wound the whole way round has no ends to offer')
  if (at(cap).follows) fail('the cap is still following a place that is not there')
  else if (!near(place(cap), stood)) fail(`the cap moved to ${show(place(cap))}`)
  else ok('so the cap lets go, exactly where it was standing')
}

/* ------------------------------------------------------------- loops -- */

console.log('\na loop is refused on the way in, and survived if one appears…')
{
  reset()
  const a = put('cube', {}, [0, 10, 0])
  const b = put('cube', {}, [30, 10, 0])
  follow(b, a, 'right')

  if (!wouldLoop(store().objects, a, b)) fail('a two-block loop was not seen')
  else ok('a follows b following a is refused')

  const c = put('cube', {}, [60, 10, 0])
  follow(c, b, 'right')
  if (!wouldLoop(store().objects, a, c)) fail('a three-block loop was not seen')
  else ok('and so is a longer way round')
  if (wouldLoop(store().objects, c, a)) fail('an honest chain was called a loop')
  else ok('an honest chain is not')

  // Fed one directly, the way a hand-edited file could: nothing hangs, and
  // every block caught in it lets go where it stands.
  const looped = store().objects.map((o) =>
    o.id === a ? { ...o, follows: { to: c, spot: 'right', offset: [0, 0, 0], turn: [0, 0, 0] } } : o
  )
  const stood = looped.map((o) => o.position)
  const settledOut = settleFollowers(looped)
  if (settledOut.some((o) => o.follows)) fail('a block in a loop kept holding on')
  else ok('a loop in a file is unpicked rather than spun on')
  if (!settledOut.every((o, i) => near(o.position, stood[i]))) fail('unpicking a loop moved something')
  else ok('and nothing in it moves')
}

/* --------------------------------------------------------------- undo -- */

console.log('\nundo puts back the link and everything downstream of it…')
{
  reset()
  const pipe = put('pipe', { radius: 30, wall: 6, height: 20, sweep: 270 }, [0, 10, 0])
  const cap = put(
    'cylinder',
    { bottomRadius: 3, topRadius: 3, height: 20 },
    worldSpot(at(pipe), 'endB').origin.toArray()
  )
  store().setSelection([cap])
  showAll()
  const why = store().followNearest()
  if (why) fail(`following the nearest block was refused — ${why}`)
  else if (!at(cap).follows) fail('nothing took hold')
  else ok(`it takes hold of the pipe's ${at(cap).follows.spot}`)

  const stood = [...place(cap)]
  reshape(pipe, { radius: 50 })
  if (near(place(cap), stood)) fail('the cap did not move with the radius')
  else ok('the cap moves with the radius')

  store().undo()
  if (!near(place(cap), stood)) fail(`undo left the cap at ${show(place(cap))}, not ${show(stood)}`)
  else ok('undoing the reshape brings the cap back with the pipe')

  store().undo()
  if (at(cap).follows) fail('undoing the follow left it following')
  else if (!near(place(cap), stood)) fail('undoing the follow moved the cap')
  else ok('undoing the follow lets go, and still moves nothing')
}

/* ----------------------------------------------------- out to a file -- */

console.log('\nout to a file and back…')
{
  reset()
  const pipe = put('pipe', { radius: 30, wall: 6, height: 20, sweep: 270 }, [0, 10, 0])
  const cap = put(
    'cylinder',
    { bottomRadius: 3, topRadius: 3, height: 20 },
    worldSpot(at(pipe), 'endB').origin.toArray()
  )
  follow(cap, pipe, 'endB')
  const saved = JSON.parse(JSON.stringify(store().serialize()))

  const back = migrate(saved)
  const capBack = back.objects.find((o) => o.id === cap)
  if (!capBack?.follows) fail('the link did not survive the file')
  else ok('the link survives the file')
  if (!near(capBack.position, place(cap))) fail('the cap came back somewhere else')
  else ok('and the cap comes back standing where it stood')

  // A file naming a block that is not in it degrades to a loose block rather
  // than to a crash.
  const cut = migrate({ ...saved, objects: saved.objects.filter((o) => o.id !== pipe) })
  const orphan = cut.objects.find((o) => o.id === cap)
  if (orphan?.follows) fail('a link to a block that is not in the file came back')
  else ok('a link to a block that is not in the file comes back loose')
  if (!near(orphan.position, place(cap))) fail('and it moved on the way in')
  else ok('and it does not move on the way in')
}

/* -------------------------------------------------------- copy, paste -- */

console.log('\na copy brings its link only if it brought its anchor…')
{
  reset()
  const base = put('cube', {}, [0, 10, 0])
  const peg = put('cylinder', { bottomRadius: 3, topRadius: 3, height: 10 }, [0, 25, 0])
  follow(peg, base, 'top')

  store().setSelection([peg])
  store().duplicate()
  const copy = store().objects.find((o) => o.id !== peg && o.type === 'cylinder')
  if (copy.follows) fail('a copy left on its own came back holding on to the original')
  else ok('a copy that left its anchor behind arrives loose')

  store().setSelection([base, peg])
  store().duplicate()
  const pair = store().selectedIds.map((id) => at(id))
  const copiedPeg = pair.find((o) => o.type === 'cylinder')
  const copiedBase = pair.find((o) => o.type === 'cube')
  if (copiedPeg?.follows?.to !== copiedBase?.id) {
    fail('a copy that brought its anchor is following the wrong block')
  } else ok('a copy that brought its anchor follows the copy, not the original')
}

console.log(problems ? `\n${problems} problem(s)` : '\nall clear')
process.exitCode = problems ? 1 : 0
