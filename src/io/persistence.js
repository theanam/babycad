/**
 * The session cache, and nothing else.
 *
 * Builds used to live in this browser's localStorage under names, which made
 * the browser look like a filing cabinet it is not: clear your site data and
 * the cabinet is empty. Builds are files on disk now (see io/files); what is
 * left here is a cache of the tabs you had open, so a refresh or a closed
 * laptop doesn't cost you the afternoon. It is a safety net under the file,
 * never the place the file lives.
 */
import { SCENE_VERSION } from '../constants'
import { getShapeDef, normalizeParams } from '../shapes'
import { adoptMeshes, hasMesh, meshesFor } from '../shapes/meshStore'
import { resolvePatches, sanitizeVariables } from '../scene/variables'
import { settleFollowers } from '../scene/follow'

const SESSION_KEY = 'babycad.session.v1'

// Where builds used to be kept, back when the app had a library of its own.
// Read once, to hand them back as tabs, and then left alone.
const LEGACY_PROJECTS_KEY = 'babycad.projects.v1'
const LEGACY_AUTOSAVE_KEY = 'babycad.autosave.v1'
const LEGACY_TAKEN_KEY = 'babycad.projects.rescued.v1'

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    // Quota exceeded, or storage blocked (private mode / disabled cookies).
    return false
  }
}

export function isStorageAvailable() {
  try {
    const probe = '__babycad__'
    localStorage.setItem(probe, '1')
    localStorage.removeItem(probe)
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------- session -- */

/** Keep the open tabs across an accidental refresh. */
export function writeSession(snapshot) {
  writeJSON(SESSION_KEY, snapshot)
}

/**
 * Drop blocks whose imported model did not survive the refresh.
 *
 * The session cache carries objects, groups and variables — not an imported
 * model's triangles, which are in `shapes/meshStore` beside the scene and are
 * megabytes rather than kilobytes. localStorage has a few megabytes for
 * everything, so putting them in would not save one big build and would take
 * the whole cache down with it when it overflowed. The file is where a model
 * lives; the session cache has never been the filing cabinet.
 *
 * What it must not do is bring the block back without it. A model with no
 * triangles builds as `nothingToDraw()`, which is a real object, visible,
 * selectable, and drawing nothing — a ghost that the clearance readout
 * measures to, Align lines things up against and a drag box catches. It cannot
 * be drawn, exported or cut with, and nothing anybody does will bring its
 * triangles back, so it is not a block any more. It goes, and the count goes
 * back so somebody can be told why.
 *
 * Memberships go with it, or a combine is left holding an id for a block that
 * is not there.
 */
export function dropGhostModels(snapshot) {
  let dropped = 0
  const docs = (snapshot?.docs ?? []).map((d) => {
    const objects = d.scene?.objects ?? []
    const gone = new Set(
      objects.filter((o) => o?.type === 'model' && !hasMesh(o?.params?.mesh)).map((o) => o.id)
    )
    if (!gone.size) return d
    dropped += gone.size
    return {
      ...d,
      scene: {
        ...d.scene,
        objects: objects.filter((o) => !gone.has(o.id)),
        groups: (d.scene.groups ?? [])
          .map((g) => ({ ...g, memberIds: (g.memberIds ?? []).filter((id) => !gone.has(id)) }))
          .filter((g) => g.memberIds.length > 1),
      },
    }
  })
  return { snapshot: snapshot ? { ...snapshot, docs } : snapshot, dropped }
}

/**
 * The tabs from last time, each build brought up to the current schema.
 *
 * Returns `{ session, droppedModels }` — the second being how many imported
 * blocks could not come back, which is worth saying out loud rather than
 * leaving as a gap in the build.
 */
export function readSession() {
  const saved = readJSON(SESSION_KEY, null)
  const docs = (saved?.docs ?? [])
    .map((d) => ({ ...d, scene: migrate(d.scene) }))
    .filter((d) => d.scene)
  if (!docs.length) return { session: null, droppedModels: 0 }
  // After `migrate`, which is what would have adopted any triangles the cache
  // did carry — so this asks the store only once it is as full as it will get.
  const { snapshot, dropped } = dropGhostModels({ activeId: saved.activeId, docs })
  return { session: snapshot, droppedModels: dropped }
}

/**
 * The builds from the old in-browser library, handed over once so they can be
 * opened as tabs and saved somewhere real. They are not deleted: the key is
 * simply never read again, which costs a few kilobytes and means a mistake
 * here isn't the kind you can't take back.
 */
export function takeLegacyProjects() {
  try {
    if (localStorage.getItem(LEGACY_TAKEN_KEY)) return []
    localStorage.setItem(LEGACY_TAKEN_KEY, new Date().toISOString())
    const all = readJSON(LEGACY_PROJECTS_KEY, {})
    return Object.entries(all)
      .map(([name, entry]) => ({ name, scene: migrate(entry?.scene) }))
      .filter((p) => p.scene?.objects?.length)
      .slice(0, 12)
  } catch {
    return []
  }
}

/* ---------------------------------------------------------------- tour -- */

const TOUR_KEY = 'babycad.tour.v1'

/**
 * Whether to play the tour, answered once per browser.
 *
 * The answer is written down the moment it is asked, so the tour plays on the
 * first visit and never again — a refresh halfway through included. Somebody
 * who wants it back has the Help sheet.
 *
 * A browser that already holds anything of ours belongs to somebody who was
 * here before the tour existed. They know their way around, so they are
 * marked as having seen it and left to get on. Asked before anything else at
 * startup writes a key, or the answer would be "yes, somebody was here" on
 * every first visit.
 *
 * Storage that refuses to be read gets a no. With nowhere to remember the
 * answer the tour would open on every single visit, and once is the promise.
 */
export function claimFirstTour() {
  try {
    if (localStorage.getItem(TOUR_KEY)) return false
    let returning = false
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith('babycad.')) returning = true
    }
    localStorage.setItem(TOUR_KEY, new Date().toISOString())
    return !returning
  } catch {
    return false
  }
}

/** The single build the old autosave held, if this is the first run since. */
export function takeLegacyAutosave() {
  const scene = readJSON(LEGACY_AUTOSAVE_KEY, null)
  return scene ? migrate(scene) : null
}

/**
 * Bring an older scene up to the current schema.
 *
 * v1 scenes have no `params` at all. `normalizeParams` fills in the shape's
 * defaults, which are precisely the fixed geometry v1 drew — so an old build
 * reopens looking identical, and is editable from there. It also clamps and
 * type-checks every value, so a hand-edited or truncated file can't reach a
 * builder with a tooth count of `"lots"`.
 *
 * v2 scenes have no variables, which is just an empty list. The one thing
 * worth care is a *binding* pointing at a variable that isn't in the file:
 * `resolvePatches` prunes those, and then the parameters it re-resolves are
 * exactly the plain numbers already stored, so a half-edited file degrades to
 * unlinked values rather than to a crash.
 */
/**
 * Parameters that have been renamed, carried across.
 *
 * `normalizeParams` keeps only the keys a shape declares now, so a rename is
 * silent data loss: the old value is dropped and the new key comes back as its
 * default. A ball saved as a three-quarter ball would have quietly become a
 * whole one.
 */
function renamed(type, params) {
  if (type !== 'sphere' || !params || typeof params !== 'object') return params
  if (params.sweep !== undefined || params.slice === undefined) return params
  return { ...params, sweep: params.slice }
}

export function migrate(scene) {
  if (!scene || typeof scene !== 'object') return null
  // Imported models travel inside the file (v6 and up). They go back into the
  // store before anything is built, so a block that refers to one finds it
  // there rather than coming up empty on the first frame. Nothing to adopt is
  // the normal case: only a build with an import in it carries any.
  adoptMeshes(scene.meshes)
  const rawObjects = Array.isArray(scene.objects) ? scene.objects : []
  const variables = sanitizeVariables(scene.variables)
  const known = new Set(variables.map((v) => v.id))

  // Pre-v4 builds were drawn in world units, where a cube was 1 across; the
  // world is millimetres now and that same cube is 20. Scaling on the way in
  // is what keeps an old build the size it looks, rather than a speck in the
  // corner of a plate that grew twenty times around it.
  const legacy = !(Number(scene.version) >= 4)
  if (legacy) scaleVariablesToMm(variables, rawObjects)

  const objects = rawObjects
    // A type this build doesn't know (a scene from a newer version) is kept
    // rather than dropped; it falls back to a cube instead of vanishing.
    .filter((o) => o && typeof o.id === 'string' && typeof o.type === 'string')
    .map((o) => ({
      id: o.id,
      type: o.type,
      params: normalizeParams(o.type, renamed(o.type, legacy ? paramsToMm(o.type, o.params) : o.params)),
      bindings: bindingsOf(o.bindings, known),
      position: scaleTriple(triple(o.position, [0, 0.5 * MM, 0]), legacy ? MM : 1),
      rotation: triple(o.rotation, [0, 0, 0]),
      scale: triple(o.scale, [1, 1, 1]),
      color: typeof o.color === 'string' ? o.color : '#FFC93D',
      // Anything older than v5 predates holes, so `hole` is simply absent and
      // every block comes back solid — which is what it was.
      hole: o.hole === true,
      // Older files predate locking, so every block comes back free to move,
      // which is what it was.
      locked: o.locked === true,
      parentGroupId: o.parentGroupId ?? null,
      // Older files predate following, so `follows` is simply absent and
      // every block comes back sitting where it was put, which is what it
      // was doing.
      follows: followOf(o.follows),
    }))

  // A follow pointing at a block that is not in the file has nothing to hold
  // on to. Cut here rather than left for `settleFollowers`, so the block that
  // is saved next is honest about it.
  {
    const here = new Set(objects.map((o) => o.id))
    for (const o of objects) if (o.follows && !here.has(o.follows.to)) o.follows = null
  }

  // Apply the variables, so a file whose stored values disagree with its
  // variables (hand-edited, or written by a crash mid-drag) comes back in
  // agreement rather than showing one number and exporting another.
  const settled = [...objects]
  for (const patch of resolvePatches(objects, variables)) {
    const at = settled.findIndex((o) => o.id === patch.id)
    if (at !== -1) settled[at] = { ...settled[at], ...patch.after }
  }

  return {
    version: SCENE_VERSION,
    // And the same for the places: a file whose stored positions disagree
    // with what the blocks they follow now say — hand-edited, or written by
    // an older version of a shape whose spots have since moved — comes back
    // in agreement. It is also what unpicks a loop, if a file ever carries
    // one, by cutting every link caught in it.
    objects: settleFollowers(settled),
    // Only the models this build actually uses, so deleting an imported block
    // and saving does not keep carrying its triangles around forever.
    meshes: meshesFor(settled),
    groups: (Array.isArray(scene.groups) ? scene.groups : []).filter(
      (g) => g && typeof g.id === 'string' && Array.isArray(g.memberIds)
    ),
    variables,
    createdAt: scene.createdAt ?? new Date().toISOString(),
    updatedAt: scene.updatedAt ?? new Date().toISOString(),
  }
}

/* ------------------------------------------------- v3 -> v4: millimetres -- */

const MM = 20

/**
 * Multiply the lengths in one shape's stored parameters, and only those: a
 * gear's tooth *count* and a sweep in degrees mean the same thing at any
 * scale, and multiplying them would turn a 16-tooth gear into a 320-tooth
 * one. `length: true` on the spec is what says a number is a length; see the
 * `size` helper in shapes/index.js.
 */
function paramsToMm(type, raw) {
  if (!raw || typeof raw !== 'object') return raw
  const specs = getShapeDef(type)?.params
  if (!specs) return raw
  const out = { ...raw }
  for (const spec of specs) {
    if (spec.length && Number.isFinite(out[spec.key])) out[spec.key] *= MM
  }
  return out
}

/**
 * A variable is scaled only if every parameter following it is a length. One
 * driving a radius here and a tooth count there has no single right answer —
 * it was already a strange thing to build — and leaving it alone keeps the
 * tooth count right, which is the half a kid is more likely to notice.
 */
function scaleVariablesToMm(variables, rawObjects) {
  const allLengths = new Map()
  for (const o of rawObjects) {
    const specs = getShapeDef(o?.type)?.params
    if (!specs || !o?.bindings) continue
    for (const [key, id] of Object.entries(o.bindings)) {
      const isLength = specs.find((spec) => spec.key === key)?.length === true
      allLengths.set(id, (allLengths.get(id) ?? true) && isLength)
    }
  }
  for (const v of variables) {
    if (v.kind === 'number' && allLengths.get(v.id) && Number.isFinite(v.value)) v.value *= MM
  }
}

const scaleTriple = (t, by) => (by === 1 ? t : t.map((n) => n * by))

/**
 * A stored `follows` record, or null. Shape only — whether the block it names
 * is actually in the file is settled above, once they have all been read.
 */
const followOf = (raw) => {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.to !== 'string' || typeof raw.spot !== 'string') return null
  return {
    to: raw.to,
    spot: raw.spot,
    offset: triple(raw.offset, [0, 0, 0]),
    turn: triple(raw.turn, [0, 0, 0]),
  }
}

const bindingsOf = (raw, known) => {
  if (!raw || typeof raw !== 'object') return null
  const kept = {}
  for (const key of Object.keys(raw)) {
    if (typeof raw[key] === 'string' && known.has(raw[key])) kept[key] = raw[key]
  }
  return Object.keys(kept).length ? kept : null
}

const triple = (v, fallback) =>
  Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n)) ? [...v] : [...fallback]
