# Demo script, four minutes

Live: https://statesync-web.statesync-web.workers.dev

`tests/e2e/demo.mjs` performs exactly these steps. Say the words in quotes or your own.

## The day before

1. Open the site on the laptop and the phone (Chrome). Reload if it says "A new version is ready".
2. Laptop: create the demo workspace. **Devices → Add my device**, scan with the phone, compare the six digits, let it in.
3. Laptop: **Devices → Make a recovery code**. Keep it somewhere safe.
4. Open `/preflight` on both. Everything must say Pass. "Opens without internet" may take a minute on a slow network.
5. Second laptop: pair it too, as a spare.
6. Record one good run as a video. If everything else fails, show that.
7. Nobody deploys anything from now on.

## Ten minutes before

1. Run `/preflight` on both devices **on the venue's network**. If it fails, use the phone's hotspot for the laptop.
2. Open `/?chaos` on the laptop. **Chaos → Load the demo dashboard**, confirm, then press **Chaos** again to hide it.
3. Phone: open the site once, so it has everything. Then put it aside, screen on. Laptop: brightness up.
4. Power connected, automatic sleep off, notifications off.

## The four minutes

| Time | Do | Say |
|---|---|---|
| 0:00 | Laptop, Design. Calculator: type `sum(Revenue) - sum(Co`. Click the first chart, replace its title with `Revenue by mnth`. Press ← three times. Wait two seconds | "I am in the middle of a word and in the middle of a sum." |
| 0:40 | Kill the browser (Task Manager, or hold the power button). Phone: open the site, **Continue here**. Type the missing `o`, Enter | "Eight of eight kinds of state, measured by reading the screen again. The fingerprints match. Even the caret is in the same letter." |
| 1:20 | Laptop: open it, press **Continue here**. Airplane mode on **both**. Change the name and a colour. **Show Light Beam**. Phone: **Devices → Receive by Light Beam**, scan, **Continue here** | "These edits exist only on this laptop. No network reaches them. Light does. Signed, encrypted, and the phone carries them." |
| | Phone online, then laptop online | "The laptop now sends the same edits again. Nothing is doubled." |
| 2:10 | Airplane mode on both. Change the **same** name on both. Both online. **1 to decide** | "Most tools silently keep one. We keep both, show what was there before, and ask. Or write a third." Decide. |
| 2:45 | Laptop: **Publish**, then kill the browser during the steps. Phone: wait 8 seconds, **Continue publishing** | "Killed half way. Continued on another device. Exactly one page, and it shows what was reviewed." |
| 3:15 | Laptop: open it. Hand it to a judge: **Chaos**. Afterwards: switches off, **Was anything lost?** | "Cut it, lose messages, double them, crash it. Then ask the server directly." |
| 3:45 | | "Other apps save your data. We save your moment." |

## If something goes wrong

| What happens | What to do |
|---|---|
| The card says **Stay where I am** or **Continue here** | Press **Continue here**. Clicking elsewhere finishes the half-typed word, and if the other device already finished it, you get a conflict. That is correct, but not what you want to show here |
| The camera does not read the code | Brightness up, 30 cm, hold still. Otherwise **Save as a file instead** |
| The phone shows no card | **Devices → Continue here** on the phone |
| Publishing cannot be continued yet | It takes six seconds without a sign of life before it counts as interrupted |
| Messages are being lost in chaos mode and nothing seems to happen | That is the fault being simulated. Up to 20 seconds. Keep talking |
| No network at the venue | Phone hotspot. Light Beam and everything except publishing and pairing work without it |
| The browser asks to reload for a new version | Press it. Nothing is lost |
| Everything is broken | Second laptop, or the video |

## Questions judges may ask

- **Why not Yjs or Automerge?** Yjs silently discards one of two concurrent edits of the same field; in our test of it, in 49.4% of the cases it was the later one. Neither can enforce permissions for each edit.
- **What exactly is restored?** The eight kinds in the problem statement: place, text and caret, step, selection, calculations, screens, permissions, unfinished actions. The last two are never restored but asked from the server, because they may have changed.
- **Is animated QR new?** No. Moving signed, mergeable application state with it is what we built.
- **Isn't the server a single point of failure?** For agreement, yes. Editing, crash recovery and Light Beam work without it.
- **How do you know nothing is lost?** 10,000 random schedules with an independent checker, real browsers killed at every step, and hundreds of deliberate breakages of our own code to see whether the tests notice.
- **How is it secured?** `security.md` lists every risk with its test.
- **What can it not do?** A laptop that is offline **and** switched off keeps its edits until it is back. A new device needs the internet once. The server can read the content. It restores state the app declares, not arbitrary JavaScript. It has not been tested on a real iPhone.

## Do not say

"First in the world." Animated QR and cross-device sync both existed. Say: "We apply optical transfer to signed, mergeable application state."
