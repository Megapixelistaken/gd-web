# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Public players: anyone with the link who owns Geometry Dash on Steam and wants to play it in a browser (desktop and phone). Most arrive cold and only see the loading screen and the "use your own copy" file picker before the game starts.

## Product Purpose
Runs Geometry Dash 2.209 (Steam build 26002420) as WebAssembly in the browser, using the player's own game files, with online features (levels, songs, chests, quests, leaderboards) through relays. Success: the player gets from the link to the main menu quickly and without confusion.

## Positioning
Unofficial web port. Original web port by Bog; fixes and this version by Megapixel. No game files are hosted: the player supplies their own Steam copy, so owning the game is required to play.

## Operating Context
Loaded in desktop and mobile browsers. First visit: the player picks their game folder, a .zip, or a link; later visits load the cached data. Loading takes seconds (wasm compile, engine start, saved data).

## Capabilities and Constraints
- The engine reads the canvas size once at boot; the loading screen sits over the canvas until the first frame.
- The loader script exposes `window.gdLoad*` hooks called from the asset loader; they must keep working.
- Page text elsewhere is drawn with the scrambled `ScSans` font; new loader text must render readably (`data-noscramble`, or its own font).
- Errors: show a short plain message, with a "Show logs" button that reveals the technical log.

## Brand Commitments
- Credits: "Port by Bog. Modded by Megapixel."
- RobTop notice must say that the game belongs to RobTop and that you need to own it to play (the old "Buy the original game to support him" wording is wrong here: buying is required, not optional).
- Geometry Dash belongs to RobTop Games; this is unofficial. No RobTop logos or art beyond the existing loading background (`ref/fondo_gd.jpg`).

## Evidence on Hand
- Loading background: `ref/fondo_gd.jpg`.
- Loading tips list in `index.html`.
