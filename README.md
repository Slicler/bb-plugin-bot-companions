# Bot Companions

Little pixel-block versions of your [bb](https://getbb.app) bots that live in their own chats. Each companion sits by the message box, watches while you type, thinks while the chat is working and talks while it replies. Pick one up and it hangs from your cursor like a water balloon, then flies, lands, squashes and reforms when you let go.

![Four companions: round, cloud, blob and triangle](docs/companions.png)

## What you get

- **A soft-body character per bot.** Bodies are solid, flat blocks drawn from a small particle simulation, so they stretch, drip and wobble but never show shading. The shape (round, cloud, triangle, blob, squircle, capsule) and colour come from each bot's own avatar settings, and each shape gets its own face.
- **Moods.** Idle (breathing, blinking, glancing around), watching (follows the caret while you type), thinking (eyes up, thought bubble) and talking (mouth flaps while a reply streams in).

![One companion across moods: idle, happy, watching, thinking, talking](docs/moods.png)
- **Play.** Tap to greet. Drag to pick it up and throw it, or release gently at the composer’s top edge to perch. Its feet dangle and it rides the edge as the composer grows. Double-click, or focus it and press Escape, to send it home. Where you leave it is remembered per chat.
- **A header toggle** to hide or show the companion in each chat, and a **Bot characters** switch in the sidebar footer that turns every companion off (and freezes the animated sidebar avatars) on that device.
- **Antics.** Humming, bubblegum, a lightbulb, heart eyes after a thank-you, a rain cloud when things keep failing, a peek over the message box, cursor chases, a puddle nap and a waking stretch. It solves a Rubik's cube while searching, floats in a Navigator's spice tank while it's on the web, and puts on Neo's shades at a terminal of falling code while editing. During a long command it does a different job each time: any of those, or forging a red-hot blade, stacking blocks, pacing, reading a scroll, typing or playing with a joystick. Throws are fun ("wheee", then a grin); only a hard shake or an extreme fling makes it dizzy. Resize the companion in a chat with the scroll wheel or a pinch; each bot remembers its size.
- **One world.** Accessories, props and effects are drawn on the body's own block grid and follow the same physics: hats ride the body on a spring (lagging, tilting, squashing with it) and fly off on an extreme fling, then the bot hops over to put them back on. Rain and sweat really fall, run off the head and splat; busywork blocks drop, stack and topple; overhead things trail on a soft spring; arms grow out of the body; and things form and crumble block by block instead of fading.
- **Per-bot accessories.** In the sidebar footer's Bot characters panel, choose Automatic, None, or any accessory for each bot. Automatic uses name-based defaults; custom choices are saved on that device, and unmatched names have no accessory by default.

## Requirements

- bb 0.45 or newer.
- The [Bots Sidebar](https://github.com/tobi/bb-bots-sidebar) plugin. Companions take their identity from its `bots_list` RPC: a chat gets the bot it is bound to, otherwise the bot whose main thread it is, otherwise the owner of its project. Chats with no bot show no companion.

## Install

```sh
bb plugin install git:https://github.com/Slicler/bb-plugin-bot-companions.git
```

Or clone it and run `bb plugin install .` from the folder. Installing from Git builds the plugin for you.

## Power use

The animation is built to be cheap:

- Each frame's blocks are recorded first and the canvas is only repainted when they change, so a resting companion repaints a few times a second.
- The canvas covers only the companion, not the window, and moves with a compositor-only transform.
- Companions target 60 fps while the BB window has focus. When another app has focus, animation and tool polling pause. A status or layout change can refresh the pose once. Hidden windows skip drawing. Moving bodies use a fixed 180 Hz physics step. At rest the renderer reuses the silhouette while blinks, gaze and breathing continue. Adjacent pixels share one horizontal drawing command.
- The chat transcript is only read while the chat is working.
- Reduced motion, and bb's Calm mode (`html[data-calm]`), stop the ambient motion.

To save power on a machine nobody sits at, set `OFF_ON_HOST = true` at the top of the **Power** block in `app.tsx`. Companions then start off at `localhost` and on everywhere else (a saved choice always wins).

If another plugin sets `html[data-bb-resting]`, every companion switches off on every device until the attribute is removed.

## Development

```sh
npm install
./node_modules/.bin/tsc --noEmit --skipLibCheck
bb plugin build
bb plugin reload bot-companions
```

- `softbody.ts`: particle simulation (springs, pressure, tearing, drops, grab and throw).
- `sprites.ts`: block rendering, faces and moods.
- `app.tsx`: the chat header slot, animation loop, and sidebar switch.
- `server.ts`: provides activity and standalone bot lookups. With Mobile enabled, the companion reads the shared display roster via the window event sc:roster:v1. It never receives private bot state.

This is a stylized viscoelastic animation, not a scientific fluid solver.

## License

MIT
