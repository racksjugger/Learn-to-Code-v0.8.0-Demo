// Makes a short synthetic coding tutorial for testing: editor-like code frames rendered by ffmpeg, with
// Windows text-to-speech narration. Some code is only shown, never said, like in real videos. The exact final files
// are written next to the video, so screen reading and lessons can be checked against the truth.
// Usage: npm run test-video   (writes .cache/test-video/counter-tutorial.mp4; never committed)
//        npm run test-video -- multi   (two projects in one video: two-projects.mp4, for mini lessons)
//        npm run test-video -- concepts   (slides and narration, no code on screen: variables-concepts.mp4, for
//        concept lessons; one claim is out of date on purpose, for the "Heads up" note)
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findFfmpeg, probeDuration } from '../src/media/ffmpeg';
import { run } from '../src/proc';

type Scene = { file?: string; code?: string[]; say: string; slide?: string };

const HTML = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="UTF-8">',
  '  <title>Counter App</title>',
  '  <link rel="stylesheet" href="style.css">',
  '</head>',
  '<body>',
  '  <h1>Counter</h1>',
  '  <p id="count">0</p>',
  '  <button id="decreaseBtn">-</button>',
  '  <button id="increaseBtn">+</button>',
  '  <script src="script.js"></script>',
  '</body>',
  '</html>',
];
const CSS = [
  'body {',
  '  font-family: Arial, sans-serif;',
  '  text-align: center;',
  '  background-color: #f2f4f8;',
  '}',
  '#count {',
  '  font-size: 64px;',
  '  margin: 20px;',
  '}',
  'button {',
  '  font-size: 32px;',
  '  width: 70px;',
  '}',
];
const JS = [
  'let count = 0;',
  'const countDisplay = document.getElementById("count");',
  'const decreaseBtn = document.getElementById("decreaseBtn");',
  'const increaseBtn = document.getElementById("increaseBtn");',
  '',
  'function updateCount() {',
  '  countDisplay.textContent = count;',
  '}',
  '',
  'decreaseBtn.addEventListener("click", () => {',
  '  count--;',
  '  updateCount();',
  '});',
  '',
  'increaseBtn.addEventListener("click", () => {',
  '  count++;',
  '  updateCount();',
  '});',
];

const SCENES: Scene[] = [
  { slide: 'Build a Counter App\nHTML, CSS and JavaScript', say: 'Hi everyone! In this video we will build a simple counter app with HTML, CSS and JavaScript. Let us get started.' },
  { file: 'index.html', code: HTML.slice(0, 2), say: 'First, create a file called index dot html. Type the doctype H T M L, then an html element with lang equals E N.' },
  { file: 'index.html', code: [...HTML.slice(0, 7), ...HTML.slice(13)], say: 'Inside, add a head with a meta charset of U T F 8, a title that says Counter App, and a link to our style sheet, style dot css.' },
  { file: 'index.html', code: [...HTML.slice(0, 10), ...HTML.slice(13)], say: 'In the body, add an h1 heading that says Counter, and a paragraph with the id count that starts at zero.' },
  { file: 'index.html', code: HTML, say: 'Then add two buttons: one with the id decrease button showing a minus sign, and one with the id increase button showing a plus. Finally, link our script dot J S file.' },
  { file: 'style.css', code: CSS.slice(0, 5), say: 'Now create style dot css. Style the body with a simple font, center the text, and give it a light background color.' },
  { file: 'style.css', code: CSS, say: 'Make the count really big, and make the buttons bigger too, so they are easy to click.' },
  { file: 'script.js', code: JS.slice(0, 4), say: 'Next, create script dot J S. Declare let count equals zero. Then get the count display, the decrease button and the increase button with document dot get element by ID.' },
  { file: 'script.js', code: JS.slice(0, 8), say: 'Write a function called update count that sets the text content of count display to count.' },
  { file: 'script.js', code: JS, say: 'Finally, add a click event listener to each button. Decrease subtracts one from count, increase adds one, and both call update count.' },
  { slide: 'That’s it!\nOpen index.html in your browser.', say: 'And that is it! Open index dot html in your browser and try your counter. Thanks for watching!' },
];

const COLOR_HTML = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <title>Color Changer</title>',
  '</head>',
  '<body>',
  '  <h1>Color Changer</h1>',
  '  <button id="colorBtn">Change color</button>',
  '  <script src="app.js"></script>',
  '</body>',
  '</html>',
];
const COLOR_JS = [
  'const colors = ["tomato", "gold", "skyblue", "violet"];',
  'const colorBtn = document.getElementById("colorBtn");',
  'let index = 0;',
  '',
  'colorBtn.addEventListener("click", () => {',
  '  index = (index + 1) % colors.length;',
  '  document.body.style.backgroundColor = colors[index];',
  '});',
];

/** Two unrelated projects in one video, like "2 JavaScript projects for beginners". */
const MULTI: Scene[] = [
  { slide: '2 Beginner JavaScript Projects', say: 'Hi everyone! Today we will build two small beginner projects with JavaScript: a counter and a color changer.' },
  { slide: 'Project 1: Counter', say: 'Project number one: the counter app. Let us start with the HTML.' },
  ...SCENES.slice(1, -1),
  { slide: 'Project 2: Color Changer', say: 'Project number two: the color changer. This is a brand new project in its own folder.' },
  { file: 'index.html', code: [...COLOR_HTML.slice(0, 6), ...COLOR_HTML.slice(9)], say: 'Create a new index dot html with a head and a title that says Color Changer.' },
  { file: 'index.html', code: COLOR_HTML, say: 'In the body, add an h1 that says Color Changer, a button with the id color button, and a script tag for app dot J S.' },
  { file: 'app.js', code: COLOR_JS.slice(0, 3), say: 'Now create app dot J S. Make an array called colors with tomato, gold, sky blue and violet. Get the color button by its ID, and set let index equal to zero.' },
  { file: 'app.js', code: COLOR_JS, say: 'When the button is clicked, move to the next color, and set the background color of the body to that color.' },
  { slide: 'That’s it!', say: 'And that is it for both projects. Thanks for watching!' },
];

/**
 * A concept video: it explains JavaScript variables on slides of plain words, with no code on
 * screen, and builds nothing. Scene 5 recommends var, which is out of date, so the lesson should add a "Heads up".
 */
const CONCEPTS: Scene[] = [
  { slide: 'JavaScript Variables\nExplained', say: 'Hi everyone! In this video I will explain what variables are in JavaScript, and the three ways to make one: let, const and var.' },
  { slide: 'What is a variable?\nA labeled box for a value', say: 'A variable is like a labeled box that holds a value. You give the box a name, and later you use that name to get the value back, or to put a new value in.' },
  { slide: 'Values that change', say: 'Use the keyword let to make a variable whose value can change. For example, let score equals zero. Later in your program you can write score equals ten, and the box now holds ten.' },
  { slide: 'Values that stay the same', say: 'Use const for a value that should never be given a new value. For example, const max players equals four. If you try to give it a new value later, JavaScript throws an error.' },
  { slide: 'The old way', say: 'You will also see var in older code, for example var name equals Alex. Var works a lot like let, and I still use var for most of my variables, because it is the shortest to type.' },
  { slide: 'Naming variables', say: 'Variable names cannot have spaces, and they cannot start with a number. Most JavaScript programmers use camel case: for example first name, with a capital N for the second word.' },
  { slide: 'Recap', say: 'To recap: let for values that change, const for values that stay the same, and var is the old way. Thanks for watching!' },
];

const W = 1920;
const H = 1080;

/** Writes one scene as a PNG: a slide, or an editor with a file tab, line numbers and the code so far. */
async function renderFrame(ffmpeg: string, dir: string, i: number, scene: Scene): Promise<string> {
  const out = `frame${i}.png`;
  const filters: string[] = [];
  const text = (file: string, content: string) => writeFile(path.join(dir, file), content);
  if (scene.slide) {
    await text(`slide${i}.txt`, scene.slide);
    filters.push(`drawtext=fontfile=font.ttf:textfile=slide${i}.txt:expansion=none:fontsize=72:fontcolor=0xffffff:line_spacing=30:x=(w-text_w)/2:y=(h-text_h)/2`);
  } else {
    const code = scene.code!;
    await text(`tab${i}.txt`, scene.file!);
    await text(`code${i}.txt`, code.join('\n') || ' ');
    await text(`nums${i}.txt`, code.map((_, n) => String(n + 1).padStart(2)).join('\n'));
    filters.push(
      'drawbox=x=0:y=0:w=iw:h=70:color=0x252526:t=fill',
      'drawbox=x=0:y=0:w=300:h=70:color=0x1e1e1e:t=fill',
      `drawtext=fontfile=font.ttf:textfile=tab${i}.txt:expansion=none:fontsize=30:fontcolor=0xffffff:x=30:y=20`,
      `drawtext=fontfile=font.ttf:textfile=nums${i}.txt:expansion=none:fontsize=34:fontcolor=0x858585:line_spacing=14:x=30:y=110`,
      `drawtext=fontfile=font.ttf:textfile=code${i}.txt:expansion=none:fontsize=34:fontcolor=0xd4d4d4:line_spacing=14:x=130:y=110`,
    );
  }
  const res = await run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-f', 'lavfi', '-i', `color=c=0x1e1e1e:s=${W}x${H}:d=1`, '-vf', filters.join(','), '-frames:v', '1', out], { cwd: dir, notFound: 'ffmpeg not found' });
  if (res.code !== 0) throw new Error(`ffmpeg failed on scene ${i}: ${res.stderr.slice(-500)}`);
  return out;
}

/** Speaks every scene's narration into WAV files with Windows' built-in text-to-speech. */
async function speak(dir: string, scenes: Scene[]): Promise<void> {
  const lines = scenes.map((s, i) => `$s.SetOutputToWaveFile("${path.join(dir, `say${i}.wav`)}"); $s.Speak(@'\n${s.say}\n'@)`);
  const script = ['Add-Type -AssemblyName System.Speech', '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer', '$s.Rate = 0', ...lines, '$s.Dispose()'].join('\n');
  await writeFile(path.join(dir, 'speak.ps1'), `\uFEFF${script}`);
  const res = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'speak.ps1'], { cwd: dir, notFound: 'PowerShell not found' });
  if (res.code !== 0) throw new Error(`Text-to-speech failed: ${res.stderr}`);
}

/** Builds the video: one clip per scene (still frame + narration + a short pause), joined together. */
async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('This script uses Windows text-to-speech.');
  const multi = process.argv[2] === 'multi';
  const concepts = process.argv[2] === 'concepts';
  const scenes = multi ? MULTI : concepts ? CONCEPTS : SCENES;
  const tools = findFfmpeg(process.env.FFMPEG_PATH);
  const { ffmpeg } = tools;
  const out = path.resolve('.cache', 'test-video');
  const work = path.join(out, 'work');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  await copyFile(path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'consola.ttf'), path.join(work, 'font.ttf'));
  console.log('Speaking the narration…');
  await speak(work, scenes);
  const clips: string[] = [];
  for (const [i, scene] of scenes.entries()) {
    const frame = await renderFrame(ffmpeg, work, i, scene);
    const clip = `clip${i}.mp4`;
    // An exact length for both streams (speech plus a pause); -shortest overshoots with a looped image, and the
    // picture would slowly drift behind the sound.
    const seconds = ((await probeDuration(tools, path.join(work, `say${i}.wav`))) + 1.5).toFixed(3);
    const res = await run(
      ffmpeg,
      ['-hide_banner', '-nostdin', '-y', '-loop', '1', '-framerate', '30', '-i', frame, '-i', `say${i}.wav`, '-af', 'apad', '-t', seconds, '-c:v', 'libx264', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '44100', clip],
      { cwd: work, notFound: 'ffmpeg not found' },
    );
    if (res.code !== 0) throw new Error(`ffmpeg failed on clip ${i}: ${res.stderr.slice(-500)}`);
    clips.push(clip);
  }
  await writeFile(path.join(work, 'clips.txt'), clips.map((c) => `file '${c}'`).join('\n'));
  const video = path.join(out, multi ? 'two-projects.mp4' : concepts ? 'variables-concepts.mp4' : 'counter-tutorial.mp4');
  const res = await run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', 'clips.txt', '-c', 'copy', video], { cwd: work, notFound: 'ffmpeg not found' });
  if (res.code !== 0) throw new Error(`ffmpeg couldn’t join the clips: ${res.stderr.slice(-500)}`);
  if (concepts) {
    // A concept video builds no project, so there are no expected files to compare with.
    await rm(work, { recursive: true, force: true });
    console.log(`Wrote ${video} (${((await readFile(video)).length / 1e6).toFixed(1)} MB).`);
    return;
  }
  const counter = { 'index.html': HTML, 'style.css': CSS, 'script.js': JS };
  const expected: Record<string, Record<string, string[]>> = multi ? { Counter: counter, 'Color Changer': { 'index.html': COLOR_HTML, 'app.js': COLOR_JS } } : { '': counter };
  const expectedDir = path.join(out, multi ? 'expected-multi' : 'expected');
  for (const [folder, files] of Object.entries(expected)) {
    await mkdir(path.join(expectedDir, folder), { recursive: true });
    for (const [file, lines] of Object.entries(files)) await writeFile(path.join(expectedDir, folder, file), `${lines.join('\n')}\n`);
  }
  await rm(work, { recursive: true, force: true });
  const size = (await readFile(video)).length;
  console.log(`Wrote ${video} (${(size / 1e6).toFixed(1)} MB) and the expected files in ${expectedDir}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
