# Geometry Dash web port

## Credits

* **RobTop Games:** creator of the original Geometry Dash.
* **Bog:** creator of the web port.
* **Ale7208:** improvements and bug fixes to the web port.
* **megapixel:** fixes in this copy: play from your own Steam copy of the game (no game files hosted), online play
  through your own relay (`gd-relay`), and custom song downloads.

Geometry Dash belongs to its respective creator. This is an unofficial port and is not affiliated with or endorsed
by RobTop Games.

See RELAY.md for online play.

## Playing from anywhere (a library PC, a friend's computer)

The first time on a computer, the page asks for your Geometry Dash folder. Instead of carrying it, you can keep a
.zip of it online and paste the link into the box:

1. Zip your Steam `Geometry Dash` folder (at least `GeometryDash.exe`, `libcocos2d.dll`, `libExtensions.dll` and
   `Resources`), about 275 MB.
2. Upload it and share it as "anyone with the link":
   - **Dropbox**: works directly; paste the normal share link.
   - **Google Drive**: Drive doesn't let other sites download from it, so this needs your relay (RELAY.md).
     Paste the normal share link.
   - Other hosts work if they allow downloads from other sites.
3. Make one link that does it all: `https://<your site>/?files=<your zip link>`, and shorten that with any link
   shortener. Opening it loads your files with no clicks. (Don't shorten the zip link itself: shorteners don't
   let other sites follow them.)

Keep the zip link private: it is your copy of the game.

## Slow computers

- Tools menu (Shift+Tab, or the Tab button on phones) > **Resolution: Very low** draws the game at 960x540 (Low is 1280x720). This helps most on weak
  graphics chips. Computers with 4 GB of memory or less get Low automatically. `?res=0.5` does the same as Very low.
- Antialiasing is off by default; leave it off.
- In complex levels, turn on the game's own **Low Detail Mode** (the checkbox on the level's page) where the level
  offers it, and turn off the game's extra effects in its settings.
