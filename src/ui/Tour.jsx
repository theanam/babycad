import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ClipboardArt,
  DrawingArt,
  FilesArt,
  FollowArt,
  HandlesArt,
  HandsArt,
  HelloArt,
  HolesArt,
  NumbersArt,
  ReadyArt,
  ShapesArt,
  ToolsArt,
  VariablesArt,
  WordsArt,
} from './TourArt'

/**
 * The tour: everything BabyCAD can do, one picture at a time.
 *
 * It plays by itself once, on somebody's very first visit, over the welcome
 * screen — see `claimFirstTour` in io/persistence for how "once" is kept.
 * After that it lives in the Help sheet and on the welcome screen, for anyone
 * who wants it again.
 *
 * Every page is a moving picture and a few lines beside it. The pictures
 * carry the idea and the words name it, so a page can be understood at a
 * glance and read properly by somebody who wants the detail. Skipping is one
 * press from every page, and so is jumping straight to any of them.
 *
 * Where a phone works differently from a mouse, the page says what the device
 * in hand does. Anything a finger never meets — Alt, right-drag — stays off
 * the touch pages altogether.
 */

const MOD =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? '⌘' : 'Ctrl'

/** The pages, for whichever kind of device is in hand. */
function pages(touch) {
  return [
    {
      id: 'hello',
      kicker: 'Welcome to BabyCAD',
      title: 'Build real things, in real millimetres',
      body: 'A 3D building yard that runs right here in your browser. Drop shapes on a plate, size them to the millimetre, and print what you make.',
      points: [
        'Every number is millimetres, so an STL lands in your slicer at the size it says',
        'No account and no upload — your builds are ordinary files you keep',
        'A couple of minutes to see it all. Skip whenever you like',
      ],
      Art: HelloArt,
    },
    {
      id: 'shapes',
      kicker: 'Shapes',
      title: 'Fifteen shapes, in two families',
      body: touch
        ? 'Shapes, in the bottom bar, holds everything you can put down. Tap one and it lands on the plate in front of you.'
        : 'The rail down the left holds everything you can put down. Click one and it lands on the plate in front of you.',
      points: [
        'Solids — a cube, a ball, a tube and friends — take sizes you drag or type',
        'Generators build a mechanism from a few numbers: involute gears, ISO metric screws, springs and knots',
        'Two gears with the same tooth size genuinely mesh',
      ],
      Art: ShapesArt,
    },
    {
      id: 'handles',
      kicker: 'Handles',
      title: 'Grab a handle, and that is the tool',
      body: 'Every handle on a block does one job, so there are no modes to switch between. The measurement rides along beside the block while you drag.',
      points: [
        'The block itself slides along the floor; the cone above it lifts it',
        'A corner resizes it, growing away from the opposite corner so it never sinks through the plate',
        'A coloured ball turns it about the axis of the same colour',
        touch
          ? 'Everything snaps to a tidy grid, and Grid in the bottom bar sets how fine'
          : 'Everything snaps to a tidy grid. Hold Alt to move freely for as long as you need',
      ],
      Art: HandlesArt,
    },
    {
      id: 'numbers',
      kicker: 'Numbers',
      title: 'One size, typed or dragged',
      body: 'Drag a 20 mm cube twice as wide and its Width reads 40 mm. The block and its numbers always agree, because they are the same number.',
      points: [
        // Non-breaking spaces inside each sum, so none of them wraps halfway.
        'Number boxes do arithmetic: type 120\u00a0/\u00a03, 2.4\u00a0*\u00a03 or PI\u00a0*\u00a050 and it works out the answer',
        touch
          ? 'Pull the sheet up to see every millimetre of what you picked'
          : 'Arrow keys in a box step the number up and down',
        'Edge is a number too: wind it up for a rounded or bevelled finish that prints beautifully',
      ],
      Art: NumbersArt,
    },
    {
      id: 'variables',
      kicker: 'Variables',
      title: 'Name a number, and let it drive',
      body: 'Any number can become a named variable. Point several shapes at it, drag it, and everything following it moves together.',
      points: [
        'The chain-link button beside a number turns it into a variable on the spot',
        'A variable can be a sum of others: gap\u00a0=\u00a0wall\u00a0*\u00a02 keeps up with every change to wall',
        'A sum that would wait on itself is caught, with a word about why',
      ],
      Art: VariablesArt,
    },
    {
      id: 'holes',
      kicker: 'Holes',
      title: 'Holes that really cut',
      body: 'Switch any block to a hole and it takes its own shape out of every solid it overlaps. The cutting happens in the background, so even a heavy model keeps you building.',
      points: [
        'Combine tucks the grey ghost away and leaves one solid, in one colour',
        'Split apart brings the hole back, still cutting and still yours to move',
        'Combines nest: a wheel combined onto a cart stays a wheel',
        'Holes stay out of every export — they are the tool',
      ],
      Art: HolesArt,
    },
    {
      id: 'tools',
      kicker: 'Tools',
      title: 'Line up, flip over, hold still, measure',
      body: touch
        ? 'Tap Pick more, then tap blocks to gather several, and the tools for a selection come alive.'
        : `Shift-click, drag a box over empty plate, or press ${MOD} + A to pick several blocks, and the tools for a selection come alive.`,
      points: [
        'Align surrounds the selection with nine dots: an outer dot brings faces together, the middle one centres',
        'Mirror flips one block or a whole selection, and exports the right way out',
        'The padlock holds a finished part still, and Align brings everything else to it',
        'Measure: press two places and read the distance between them',
      ],
      Art: ToolsArt,
    },
    {
      id: 'follow',
      kicker: 'Following',
      title: 'Blocks that keep their place',
      body: 'A block can follow a place on another block — a face, a corner, the open end of a pipe. Reshape the block it follows and it rides along.',
      points: [
        'With a neighbour close by, the panel offers Follow and names what it will take hold of',
        'Variables keep numbers agreeing; following keeps places agreeing',
        'Let go at any time and the block stays exactly where it stands',
      ],
      Art: FollowArt,
    },
    {
      id: 'drawing',
      kicker: 'Drawing',
      title: 'Draw a shape, then give it thickness',
      body: 'Drawing, at the bottom of the shapes, opens a flat board marked in millimetres. Boxes, circles, runs of lines and a pen for curves — every measurement is a number you can tap and type over.',
      points: [
        'An outline inside another becomes a hole, so the middle of an O just works',
        'Open a photo to trace over when you are copying something real',
        'Import an SVG and its outlines arrive at the size the file states',
      ],
      Art: DrawingArt,
    },
    {
      id: 'words',
      kicker: 'Words',
      title: 'Words, standing up off the plate',
      body: touch
        ? 'Text becomes one solid, lying face up with its thickness rising off the plate, the way a nameplate prints. Double-tap the words to change them where they stand.'
        : 'Text becomes one solid, lying face up with its thickness rising off the plate, the way a nameplate prints. Double-click the words to change them where they stand.',
      points: [
        'Fourteen typefaces: two always on hand, and twelve fetched from Google Fonts the first time you pick one',
        'The list favours rounded, heavy faces that print cleanly at small sizes',
        'Letter height and thickness are the two sizes, and the word sets its own width',
      ],
      Art: WordsArt,
    },
    {
      id: 'files',
      kicker: 'Files',
      title: 'Bring things in, take things away',
      body: 'Import an STL, OBJ, 3MF or SVG and build around it. Export STL for a printer or GLB for anything 3D, with the colours kept.',
      points: [
        touch
          ? 'Share this build hands a .babycad file to your device: Save to Files, AirDrop, send it on'
          : `Save writes a .babycad file wherever you keep your things — ${MOD} + S, and ${MOD} + O to open`,
        'Several builds open at once, each in its own tab with its own undo',
        'Everything stays on your device: no account, no server, no upload',
      ],
      Art: FilesArt,
    },
    // The clipboard is reached through the keyboard's copy and paste, which a
    // phone has no way to send. Its panel's Copy makes a duplicate, which the
    // touch page about hands covers.
    !touch && {
      id: 'clipboard',
      kicker: 'Copy and paste',
      title: 'Copy here, paste anywhere',
      body: 'Blocks go on your real clipboard with their combines, their variables and, for an imported part, its triangles. Paste them into another build, another window, or a message to a friend.',
      points: [
        `${MOD} + C and ${MOD} + V carry blocks between any two windows`,
        'Whoever receives the message pastes it straight back onto a plate',
        `${MOD} + D drops a copy right beside the original`,
      ],
      Art: ClipboardArt,
    },
    touch
      ? {
          id: 'hands',
          kicker: 'Touch',
          title: 'Made for your thumbs',
          body: 'On a phone or tablet the rails become a bottom bar and sheets that rise under your thumb, and the handles grow to fit a fingertip.',
          points: [
            'Drag one finger on bare plate to turn the view; pinch and slide with two',
            'Tap a block to pick it; tap bare plate to let go',
            'Copy, in the sheet for what you picked, drops a twin right beside it',
            'View, in the bottom bar, looks at the build from any side',
          ],
          Art: HandsArt,
        }
      : {
          id: 'hands',
          kicker: 'Keyboard',
          title: 'Quick on the keys',
          body: 'Right-drag turns the view, middle-drag (or Shift + right-drag) slides it, and scrolling zooms. A handful of keys make the rest quick.',
          points: [
            'Arrow keys nudge what you picked by one grid step, and Shift takes ten',
            'L lines up the selection; Delete removes it; Esc lets go',
            `${MOD} + Z undoes, and every build keeps its own history`,
          ],
          Art: HandsArt,
        },
    {
      id: 'ready',
      kicker: 'Ready',
      title: 'Your turn',
      body: 'Start on an empty plate, or open one of the examples and take it apart — each one shows off a different idea, from variables to gears.',
      points: [
        touch
          ? 'How this works, under the ⋯ at the top, has every detail'
          : 'How this works, behind the ? in the top bar, has every detail and every shortcut',
        'This tour lives there too, and on the welcome screen, whenever you want it again',
      ],
      Art: ReadyArt,
    },
  ].filter(Boolean)
}

export default function Tour({ touch = false, onClose }) {
  const list = pages(touch)
  const [index, setIndex] = useState(0)
  const [heading, setHeading] = useState(1) // which way the last step went, for the slide-in
  const last = index === list.length - 1
  const page = list[index]
  const next = useRef(null)

  const go = useCallback(
    (to) => {
      const clamped = Math.max(0, Math.min(list.length - 1, to))
      setHeading(clamped >= index ? 1 : -1)
      setIndex(clamped)
    },
    [index, list.length]
  )

  const forward = useCallback(() => (last ? onClose() : go(index + 1)), [last, onClose, go, index])
  const back = useCallback(() => go(index - 1), [go, index])

  // Caught on the way down, at the window, before the app's own shortcuts see
  // the key: an arrow here turns a page and must not also nudge a block that
  // happens to be picked behind the tour.
  useEffect(() => {
    const onKey = (e) => {
      const handled = {
        ArrowRight: forward,
        ArrowLeft: back,
        Escape: onClose,
      }[e.key]
      if (!handled) return
      e.preventDefault()
      e.stopPropagation()
      handled()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [forward, back, onClose])

  // Focus stays on the way forward, so Enter and Space step through it too.
  useEffect(() => {
    next.current?.focus({ preventScroll: true })
  }, [index])

  // A sideways swipe turns the page, the way any set of pictures on a phone
  // does. Measured from press to release, so a tap on a button still taps.
  const swipe = useRef(null)
  const onPointerDown = (e) => {
    swipe.current = { x: e.clientX, y: e.clientY }
  }
  const onPointerUp = (e) => {
    const from = swipe.current
    swipe.current = null
    if (!from) return
    const dx = e.clientX - from.x
    const dy = e.clientY - from.y
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return
    dx < 0 ? forward() : back()
  }

  const { Art } = page

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="tour-card">
        <div className="tour-top">
          <div className="brand-mark tour-mark" aria-hidden="true">
            <i /><i /><i />
          </div>
          <span className="tour-name">Tour</span>
          <span className="tour-count">
            {index + 1} / {list.length}
          </span>
          {!last && (
            <button className="tour-skip" onClick={onClose} title="Close the tour — How this works can bring it back">
              Skip tour
            </button>
          )}
        </div>

        <div
          key={page.id}
          className={`tour-page ${heading > 0 ? 'from-right' : 'from-left'}`}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (swipe.current = null)}
        >
          <div className="tour-art">
            <Art touch={touch} />
          </div>
          <div className="tour-copy" aria-live="polite">
            <div className="tour-kicker">{page.kicker}</div>
            <h2 id="tour-title">{page.title}</h2>
            <p>{page.body}</p>
            <ul>
              {page.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="tour-foot">
          <div className="tour-dots" role="tablist" aria-label="Tour pages">
            {list.map((p, i) => (
              <button
                key={p.id}
                role="tab"
                aria-selected={i === index}
                aria-label={p.kicker}
                title={p.kicker}
                className={`tour-dot${i === index ? ' on' : ''}${i < index ? ' seen' : ''}`}
                onClick={() => go(i)}
              />
            ))}
          </div>
          <div className="tour-nav">
            {index > 0 && (
              <button className="tour-back" onClick={back}>
                Back
              </button>
            )}
            <button ref={next} className="tour-next" onClick={forward}>
              {last ? 'Start building' : index === 0 ? 'Show me around' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
