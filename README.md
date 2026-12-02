<p align="center"><img src="docs/InkBot-logo-1.png" width="160" alt="Ink Bot Lite logo"></p>

<h1 align="center">Ink Bot Lite</h1>

<p align="center">A little ink-and-paper robot that lives on the side of your Mac screen.<br>
It chats, plays music on a retro tape deck, has a dozen games, and pulls a face for every mood.</p>

<p align="center"><a href="https://www.shuimo.studio">www.shuimo.studio</a></p>

## The story

I made Ink Bot Lite for a very simple reason.

I just wanted one place for the things I use every day.
Looking things up / listening to music / playing games.
No hunting around, no switching back and forth.
One app is enough.

What I made was never just an app.
It was a small corner I kept for myself.
After a long day, I open it,
my eyes rest, my ears rest,
my mind goes quiet.

I never expected you to love it too.
But more and more of you did.
And more and more of you wanted to make it better, together.
So let's make it better, together.
One person's corner slowly became everyone's corner.

It grew beyond anything I planned, and that is a good thing.
So Pro is on its way.
It will bring in the everyday features people actually use.
One app, for more of life.

What I want is simple —
every day you open it, it feels like an old friend is there.
Eyes at ease, ears at ease,
an assistant at hand, tools at hand,
nothing to rush, nothing to chase.

When a person relaxes, the mind relaxes.
When the mind relaxes, the soul rests.
Even when the world is a restless sea, you still have an island to rest on.

All is well, and getting better.

— Charlie Chow, Shuimo Studio

## What it does

- **A face on an LED screen.** 99 expressions drawn in LED dots. Ink Bot looks where your mouse goes, gets sleepy, sulks when you
  leave it alone, cheers when you come back, and blushes when you pat it.
- **Chat.** Quick answers with no clutter. Answers can be read aloud with the free macOS voices, or with Gemini / HeyGen voices if you add your own key.
- **Busic Player.** A pixel-art cassette deck for your own music files and playlists, with animated screens, lo-fi vinyl noise, a simple EQ,
  media-key and Now Playing support, and a Spotify embed for playlists.
- **Games.** A dozen small canvas games: Snake, Block Rain, 2048, Mine Sweep, Brick Break, Five in a Row, Sudoku, Memory Cards and more.
- **Fits in.** Transparent window, follows the system's light/dark mode, a night light in dark mode, double-click to fill the screen's height.

## Requirements

macOS 13 Ventura or later, Apple Silicon. Windows and Linux builds live in a separate repository.

## Install

Prebuilt releases are on the [Releases](../../releases) page. The app is not notarised by Apple, so the first time, right-click the app and choose **Open**.

## Build from source

You need the Xcode command line tools (`xcode-select --install`).

```bash
bash build-app.sh   # makes "Ink Bot Lite.app" here
bash make-dmg.sh    # makes dist/Ink-Bot-Lite-mac.dmg
```

| Path | What it is |
|---|---|
| `main.swift` | The native shell: transparent window, hidden answer page, reading aloud, music library, media keys |
| `ui/` | Everything you see: `index.html`, `style.css`, `app.js`, `face.js` (faces and moods), `games*.js`, `busic.html` (player), `worldview.js` (persona) |
| `docs/` | Logo artwork |

## Important: how chat works

Ink Bot Lite gets answers by opening Google's AI Mode in a hidden window, signed in with **your own** Google account, and reading the answer off the page. This is **not an official Google API**. It may stop working whenever Google changes the page, and automated use may go against Google's Terms of Service. Use it at your own risk and judgement. Ink Bot Lite never sends your questions anywhere else.

## Privacy

- Settings and chats stay on your Mac.
- API keys you add (OpenRouter, Gemini) are stored in a file only your macOS account can read, and are sent only to those services when you use their voices.

## License

MIT — see [LICENSE](LICENSE).
