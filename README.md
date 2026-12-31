# Learn to Code!

A VS Code extension that turns a coding tutorial video (a YouTube link or a video file) into a lesson you can understand. A video that builds a project becomes a **type-along lesson**: you type the project step by step. A video that explains ideas becomes a **concept lesson**: each idea is explained, you type a short example, and you answer the questions. Both work in almost any [programming language](#programming-languages).

## Demo

![Learn to Code! demo video: installation, setup, a lesson, and what's new in version 0.9](demo/demo-preview-0.9.1.webp)

Installation, setup, a lesson, and what's new in version 0.9, in under 3 minutes (no sound, captions on screen). To pause it or see it sharper, [download the video](https://github.com/racksjugger/Learn-to-Code/raw/main/demo/learn-to-code-demo.mp4) (10 MB). The example lessons are built from [“Build this stopwatch with JavaScript!”](https://www.youtube.com/watch?v=d8-LGhKtzRw) and [a number guessing game in Java](https://www.youtube.com/watch?v=QSSmxYRgi5o), both by Bro Code.

## Install

You need Windows 10 or 11, VS Code 1.103 or newer, and a Claude Pro, Max, Team or Enterprise plan to build lessons. The sample lessons need no plan and no setup.

1. Download `learn-to-code-0.9.1.vsix` from this repository. In VS Code, open the Command Palette (`Ctrl+Shift+P`), run **Extensions: Install from VSIX…** and pick the file.
2. Click the graduation cap in the Activity Bar (the left edge). Home opens, and its **Setup** box lists what's missing.
3. Click **Install all**, then **Install**. A terminal in VS Code installs everything into your Windows account, without administrator rights. The downloads include a speech model of about 550 MB. When your browser opens, log in with your Claude account.
4. When Setup says **ready to build lessons**, paste a YouTube link and press **Build lesson**.

If a step fails, Setup says in red which one and why, with the commands or downloads to do it by hand. Click **Install all** again to go on from there, or **Check again** after doing it by hand.

## Requirements

Building a lesson needs all of these, so the link box stays locked until they're ready. **Install all** gets every one of them:

- [Claude Code](https://claude.com/claude-code), logged in: writes the lessons.
- [Agent Reach](https://github.com/Panniantong/agent-reach) 1.6.1, from its GitHub release (installed with [uv](https://docs.astral.sh/uv/)): reads YouTube videos. The `agent-reach` package on PyPI is an impostor. Its own `yt-dlp` reads the video's page (once per build) and downloads YouTube audio and video, which are temporary files deleted right after use. Agent Reach itself gets the captions.
- `curl_cffi` inside Agent Reach, so its yt-dlp can imitate a browser: YouTube refuses downloads from anything else.
- [Deno](https://deno.com) (or Node.js 20+), which that yt-dlp uses to read YouTube.
- **ffmpeg**: reads the video's picture and sound.
- **Whisper** ([whisper.cpp](https://github.com/ggml-org/whisper.cpp)) and its model: turns speech into text, for video files and YouTube videos whose captions are missing or refused. Install all uses [this build](https://github.com/racksjugger/Whisper-AI-Vulkan), which runs on NVIDIA, AMD and Intel graphics cards through Vulkan, and on the processor when there's no usable card.

How long Whisper took for a 93-second video on the test laptop (the first run on a graphics card takes longer):

| Runs on | Time |
|---|---|
| NVIDIA RTX 3050 | 6 s |
| Intel Iris Xe (built into the processor) | 18 s |
| Processor only | 80 s |

- With a separate graphics card, lessons from YouTube are built from the speech instead of YouTube's captions: the ▶ video links get exact times, and no captions are downloaded (YouTube sometimes refuses those). With built-in graphics or the processor, the captions are used when there are any.
- AMD cards haven't been tested yet.
- If whisper.cpp's CUDA build is in `%LOCALAPPDATA%\Programs\whisper.cpp-cuda` and there's an NVIDIA card, it's used instead. It's about as fast, so there's no need to install it.

## Using it

1. To open Home, click the graduation cap in the Activity Bar (the left edge) or **Learn to Code!** in the status bar, or run **Learn to Code!: New Lesson** from the Command Palette (`Ctrl+Shift+P`). On Home:
   - **Paste a YouTube link** and press **Build lesson**. With the default options, Opus writes the lesson and the video's screen is read to check it. A 10-minute tutorial takes a few minutes. Whether it becomes a type-along or a concept lesson is decided for you (see below).
   - **Open Lesson** scrolls down to **Continue Lesson**. A lesson that isn't listed there (moved, or from another computer) can be added with **Upload Lesson**: pick its folder. A shared `lesson.json` opens from the link under the list.
   - **Open Video File** builds a lesson from a video on your computer, with no YouTube needed.
   - **Try a sample lesson** (**type-along** or **concepts**) needs no setup. The concept sample's written answers are checked by Claude.
   - **Theme**, at the top right, changes the colors: Dark, Light, High contrast, or the same as VS Code.
2. Press **Start**. The project folder is created in `Documents\Learn to Code\<lesson>`, and its code files follow your progress. **Save & exit** returns to Home; **Continue Lesson** picks up where you left off. **Show preview** / **Close preview** opens or closes the live page beside the lesson. What the code prints with `console.log` shows in a **Console** strip at the bottom of it. Lessons without a web page have **Run** instead (see below).
3. The **▶** links (Watch this part, the topic times) open the video at that moment in your own browser, signed in. VS Code moves to the left half of the screen, and the video goes on the right, in a window without tabs.
   - Later links jump within that window. Close it, and VS Code gets its old place back.
   - On a small screen the preview closes to make room. **Show preview** then opens it under the lesson.
   - This needs Windows, with Chrome or Edge as the default browser. Otherwise the links open in an ordinary browser tab.
4. Each lesson card is tagged **Type-Along** or **Concepts**, then with the lesson's languages. It has a **⋯** menu: **Duplicate** (a copy in a new folder, with or without your progress), **Remove from list** (the folder stays), **Rename** (the lesson and its folder; an empty name brings back the original one), **Show folder**, and **Delete** (the folder goes to the Recycle Bin, after you confirm). Finished lessons have **Repeat**: **Make a Copy** starts again in a new folder, and **Start Over** resets the same folder (its code goes to the Recycle Bin when you press Start). The lists show 5 lessons per page.

## Programming languages

A lesson can be about almost any language. What else you get depends on which one it is:

| Languages | The lesson's code is checked for mistakes | Try your code |
|---|---|---|
| HTML, CSS, JavaScript | Yes | Preview |
| Python, TypeScript, SQL, PowerShell | Yes | Run |
| C, C++, Java, C#, Go, PHP, Ruby, Lua, Rust, Kotlin, R, Julia, Dart, Bash | Yes, once you have the language | Run |
| Any other, such as Swift, Haskell or Scala | No, and the lesson says so | No |

The first time a video needs a language that isn't on your PC, you're asked what to do:

- **Download** installs it into your Windows account, without administrator rights, from its publisher. That's between 0.4 MB (Lua) and about 300 MB (C#, Julia), and the popup says how much. Then the lesson is built, and later videos in that language don't ask.
- **I already have it…** is for a language that's on your PC but wasn't found. Pick its program, such as `gcc.exe`.
- **Build without it** isn't recommended. Nothing checks the lesson's code, so it can have mistakes that look like yours, and there's no Run.

**Run** starts the program you've typed so far in a terminal, where it can also ask you questions. Press `Ctrl+C` there to stop it.

To remove a language, delete its folder in `%LOCALAPPDATA%\Programs\learn-to-code`. Ruby and R have to be uninstalled from Windows' list of apps instead.

## Concept lessons

A video that teaches programming ideas without building a project becomes a concept lesson, for example Bro Code's "Learn CSS flexbox in 10 minutes!". It goes through the video's topics in order:

1. **Learn**: the idea in plain words, with ▶ a link to that part of the video. If the video says something wrong or out of date, a **Heads up** note says what's right today.
2. **Type the example**: a few lines of example code, checked like a type-along step. When the video shows code, the example is the video's own code (read off the screen).
3. **Questions**: multiple choice, and short answers you type. Claude checks every written answer (the fast model, about 3 seconds); if Claude can't be reached, the answer is checked on your computer and a note says so.

Before you start, the intro has **Questions**: **Tries before answer revealed** (2 to start with, or **Unlimited tries**) and **Allow hints** (on). They start with your last choice, and a lesson keeps the settings it started with.

While building, every question is checked: its words must be found in the video's transcript, and a second Claude answers it without the answer key. Questions that fail are fixed once and left out if they still fail. The intro shows the result, e.g. "23 questions checked: 23 found in the video, 23 confirmed by a second answer (1 rewritten)".

## Build options (on Home)

- **Model**: Opus (recommended), Sonnet (fastest), Haiku (cheapest+slowest), or another model name. It's checked when you pick it. In tests with two videos, Sonnet took 1 to 2 minutes to write a lesson, Opus up to half a minute longer, and Haiku 2.5 to 3 minutes, because it thinks at length first. Haiku's concept lessons also had fewer questions. In an earlier test, Haiku got the code right even for an 86-minute video (610 of 612 lines matched the screen), but its explanations were short and its steps didn't follow the video's order.
- **Lesson request** (optional): what to skip, what to focus on, how long the lesson should be, or which kinds of questions it has. For example: "skip the parts about functions, focus on HTML elements, and make it 20 minutes long".
  - In a type-along lesson, the code of the parts you skip is filled in for you, so the finished project still works.
  - It can't change the project itself, or add what the video doesn't teach. The lesson's intro says what was done with your request.
  - It's for one lesson: the box is empty again once the lesson is built.
- **Minimum confidence**: type a whole number from 1 to 100 (empty means Off), or pick Off, 50, 60, 70, 80 or 90 from the ▾ list. With a minimum, each retry adds evidence (speech, then the screen), then repair passes fix the lines that differ from the screen. There's no cap. When a higher score becomes highly unlikely, you're asked whether to use the best lesson so far. Type-along lessons only.
- **Check against the video screen** (on by default): reads the code in the video's frames. The score is then measured line by line ("Matches the code on screen: 92%") instead of estimated. Concept videos are read only when they show code.

## Security and privacy

- **What's shared**: there's no account, tracking or ads. To build a lesson, Claude gets the video's title, description and words, pictures of its screen, and your lesson request. It also gets your written answers, to check them. All of that goes through your own Claude Code login.
- **Lessons from other people**: open them only if you trust the person, because a lesson can contain any code. The preview keeps that code away from your files, your clipboard and VS Code, but it can use the internet and see the pictures and sounds in the lesson's folder. Your browser doesn't seal the page off like that.
- **Run isn't sealed off either.** A program can do anything on your PC that you can, so it only starts when you click Run, and a lesson that wasn't built on your PC asks first. SQL is the exception: it runs in a database in memory, and can't use your files or the internet.
- **Building a lesson never runs its program.** The language only checks the code. SQL is tried out, but in an empty database in memory.
- **Don't double-click a lesson's code files.** Windows would run some of them as programs, such as `.js`, and `.py` if you have Python.

## Development

To run it from the source code instead of the `.vsix` (this needs Node.js 18+), open this folder in VS Code, and run `npm install` and `npm run build` in a terminal. Then press **F5** (the **Run Learn to Code** configuration): a second VS Code window opens with the extension loaded, and Home opens by itself.

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run typecheck` | TypeScript type check |
| `npm run build` | Bundles `dist/extension.js` (esbuild) and `media/webview.*` (Vite) |
| `npm run dev:webview` | Opens the screens in your browser with fake data; add `#home`, `#setup`, `#ready`, `#installing`, `#install-failed`, `#first-run`, `#many`, `#open-lesson`, `#delete`, `#duplicate`, `#repeat`, `#building`, `#attempts`, `#intro`, `#request`, `#lesson`, `#filled`, `#skipping`, `#mini`, `#dialog`, `#error` or `#model-error` to the URL. For concept lessons: `#concepts`, `#learn`, `#choice`, `#short`, `#short-text` or `#concepts-done` (short answers are checked in the browser, standing in for Claude). For languages: `#logos`, `#language`, `#language-failed`, `#without`, `#unchecked`, `#run`, `#run-ask` or `#run-done` |
| `npm run test-video` | Makes a short synthetic tutorial video (code frames and Windows text-to-speech) in `.cache/test-video/`, with the exact expected files. Add `-- multi` for a two-project video, or `-- concepts` for a concept video (slides, no code on screen) |
| `node dist/cli.js <youtube-url or video-file> [out.json]` | Builds a lesson from a terminal. Environment variables: `LESSON_MODEL`, `VERIFY_MODEL`, `SCREEN_MODEL`, `MINIMUM`, `SCREEN=0`, `AUDIO=1`, `FRESH=1`, `REQUEST`, `PROJECTS=all\|one:N`, `CACHE_DIR`, `LANGUAGE_PATHS` (JSON, such as `{"c": "D:\\mingw64\\bin\\gcc.exe"}`). It never asks about a language: a lesson in one that isn't on the PC is built without it |
| `npm run notices` | Updates `resources/third-party-notices.txt`, the licences of the bundled packages. Run it after changing dependencies |
| `npm run package` | Makes a `.vsix` you can install with **Extensions: Install from VSIX…** |

Settings (`learnToCode.*`): `lessonModel` (also set from Home), `verifyModel` (default `haiku`), `screenModel` (default `haiku`), `projectsFolder`, `openHomeOnStartup` (open Home when VS Code starts; the F5 window always does), `claudePath`, `agentReachPath`, `ytDlpPath`, `ffmpegPath`, `whisperPath`, `whisperModel`, `languagePaths` (filled in by **I already have it…**), `theme` (also set from Home). Empty paths are found automatically. The **Learn to Code!** output panel logs each step, with time and tokens for each Claude call.

Private data stays in VS Code's storage for the extension: captions, speech, screen code, lessons, and the list of project folders. Project folders only ever get your code and `.learn-to-code\` (`lesson.json`, `progress.json` and its backup), never transcripts, frames or video.

## Troubleshooting

- **"Too Many Requests"**: YouTube limits how often one computer can download captions, and refuses them now and then even when everything below is set up. Builds don't stop for that:
  - With a separate graphics card, captions aren't downloaded at all (see Requirements).
  - Otherwise, when YouTube refuses the captions, the lesson is built from the speech instead (Whisper). The Building screen shows "Turn the speech into text (YouTube refused the captions)".
  - After any refusal, Agent Reach pauses YouTube by itself for an hour. That only skips the captions: the video's page and the downloads go through its yt-dlp directly.
  - The error only appears when YouTube also refuses the video's page or a download, or when the captions are refused and Whisper isn't installed. Then wait an hour, or use **Open Video File**.
  - Each build reads the video's page once and downloads what it needs, so building many lessons in a row makes refusals more likely.
- **"Too Many Requests" on every build**: check these three things.
  - Agent Reach's yt-dlp must be able to imitate a browser. Add `curl_cffi` to Agent Reach's own Python. This doesn't change Agent Reach itself, but `agent-reach update` may undo it:

    ```powershell
    uv pip install --python "$env:APPDATA\uv\tools\agent-reach\Scripts\python.exe" "yt-dlp[curl-cffi]"
    ```

    Check it with `& "$env:APPDATA\uv\tools\agent-reach\Scripts\python.exe" -m yt_dlp --list-impersonate-targets`. Chrome and others should be listed as available.
  - Deno must be installed (see Requirements).
  - Agent Reach pins its yt-dlp (2026.08.19 in Agent Reach 1.6.1), which may be too old for YouTube's latest changes. Updating Agent Reach is the way to a newer one; add `curl_cffi` again afterwards (above).
  - An antivirus or proxy that scans HTTPS (e.g. Avast) hides yt-dlp's browser imitation from YouTube. Certificates are handled automatically, but add `*.youtube.com` to the antivirus's HTTPS-scanning exclusions (Avast: Settings → Protection → Core Shields → Web Shield → Add exceptions).
- **"ffmpeg wasn't found" or "Whisper wasn't found"**: click **Install all** on Home, or set `learnToCode.ffmpegPath`, `learnToCode.whisperPath` and `learnToCode.whisperModel`.
- **"Claude Code isn't logged in"**: click **Install all** on Home, or run `claude` in a terminal and log in.
- **"Couldn't use Opus"**: your plan may not include that model. Pick another model on Home.
- **"It's downloaded, but Windows didn't start gcc.exe"** (or another program): an antivirus may have blocked the new program. Allow it there, then try again.
- **Run shows nothing for half a minute**: some antiviruses, such as Avast, try every new program before they let it start. That happens in C, C++, Go and Rust, once each time your code has changed. Just wait.
- **Run compiles your program, but Windows doesn't start it**: an antivirus can also block a program that you made a moment ago. Allow it there, then click Run again.

## Credits

The licences of the bundled open-source packages are in `resources/third-party-notices.txt`, and the language logos are credited in `resources/logo-credits.md`. Setup downloads the other tools from their own publishers.

## Limits

English speech only. Frameworks, game engines and app projects aren't supported (React, Django, Unity, Android). A package that a program needs, such as pygame, has to be installed by hand: the lesson's intro names it. Web pages in PHP and TypeScript have no preview. In a Dart program, letters with accents that you type come out wrong unless its code uses `readLineSync(encoding: utf8)`; that's how Dart works on Windows. Videos over an hour show a warning but still build. The preview can't open links, send forms, or ask questions with `prompt()` or `confirm()`: open the page in your browser for those.
