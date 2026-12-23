# Browser setup (Web capture)

Capture with browser automation, e.g. Playwright MCP or a Playwright script run from the shell.

## Owned engine (default for QA) - the capture matrix

A browser your code launches, with a task-owned profile, pinned viewport and no user state.
Launch it so that it opens no listening port, and close the process when the capture ends. One loop produces the
whole matrix the skill requires: phone (true mobile emulation) and desktop, light and dark, top
and scrolled-to-end, plus the reduced-motion variant for motion frames. `page.screenshot()` is a
PNG of the page itself, so no browser chrome can appear in it.

Make a fresh temporary profile directory for this QA run and launch a headless browser on it
(`--headless`, `--no-first-run`, `--user-data-dir=<profile>`), using the path of an installed
browser that you detected, never a guessed path. For each route and each device (390 at DPR 3
with mobile and touch emulation and overlay scrollbars; 1440 at DPR 1; add 1920x1080 at DPR 1 for
page layouts), set the device emulation. For each colour scheme (light, dark), set the emulated
media features `prefers-color-scheme` to the scheme and `prefers-reduced-motion` to
`no-preference`, open the URL and wait for the load event and then the page's own ready state
(a locator, waitForURL, network snoop), never a sleep. Save a screenshot as
`<outDir>/<route>-<device>-<scheme>-top.png`, scroll to
`document.documentElement.scrollHeight`, and save `<outDir>/<route>-<device>-<scheme>-end.png`.
For motion frames, drive the state (hover/press/open), then capture rest, ~100 ms and settled;
repeat with `prefers-reduced-motion: reduce` for the reduced-motion pass. In a `finally` step,
clear the device emulation, close the browser, and remove the profile directory.

Chrome must already be installed; report an absent executable rather than downloading a managed
browser. For bot-scored or WAF targets use a browser profile with a pinned fingerprint seed.

## Attached engine (authenticated pages)

When the capture needs the user's login, drive the browser they are signed into instead of
cloning its profile:

Open the URL in the signed-in browser and wait for the load event. For the desktop column of the
matrix, resize the window to 1440x900 and save `<outDir>/<route>-1440-top.png`. For the phone
column, set the emulation to 390x844 with mobile on and save `<outDir>/<route>-390-top.png`. In a
`finally` step, turn the emulation off and end the automation session, also when a step before it
failed.

The attached engine follows the signed-in browser's own colour scheme; switch the OS or browser
theme between the light and dark passes, and record which theme each file carries.

NEVER launch anything against, or clear cookies/cache/site data from, the user's live profile;
the attached engine is the only sanctioned way to a signed-in page. If the signed-in browser is not
connected, relay the one human step that connects the browser the user actually uses, and wait — do
not fall back to the owned engine for an authenticated criterion.

## Capture at a fixed viewport

Match CSS viewport AND PNG dimensions: pin `deviceScaleFactor` through the device emulation (owned engine).
An attached window resize sets the window size only and leaves the device pixel ratio at the
user's display, so on the attached engine record the capture's DPR (PNG width / CSS viewport width)
and compare against a reference taken at that DPR. Never resize the PNG to force a pass; a 390-wide capture at desktop
DPR with classic scrollbars is not a phone capture. Wait for the specific page state (a locator,
a `waitForURL`, a network wait for the request), not a sleep, then compare:

```sh
node "$SKILL_DIR/scripts/visual-qa.mjs" image-diff reference.png actual.png
```

Inspect `dimensionsMatch` and `diffRatio`, then inspect the image. Close every browser and session
and the fixture server, even on a failed capture; remove the owned profile in the same `finally`.
