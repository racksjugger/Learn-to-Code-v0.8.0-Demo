import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findWhisper, findWhisperCli, parseWhisperJson, plainPaths, transcribe, type Whisper } from '../src/media/whisper';
import { CancelledError, run, type ProcResult } from '../src/proc';

vi.mock('../src/proc', async (original) => ({ ...(await original<object>()), run: vi.fn() }));

const PLAIN = /^[\x20-\x7e]*$/;
const JSON_OUT = JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1500 }, text: ' Hello.' }] });
let home: string;
let whisper: Whisper;
let wav: string;

/** Stands in for whisper-cli: writes `json` where it was asked to, and answers with `res`. */
function fakeWhisper(res: Partial<ProcResult> = {}, json: string | null = JSON_OUT) {
  vi.mocked(run).mockImplementation(async (_cmd, args, o) => {
    if (json !== null) await writeFile(path.resolve(o.cwd!, `${args[args.indexOf('-of') + 1]}.json`), json);
    return { code: 0, stdout: '', stderr: '', ...res };
  });
}

beforeEach(async () => {
  home = path.join(await mkdtemp(path.join(tmpdir(), 'ltc-whisper-')), 'José Иван 日本');
  const [programs, temp] = [path.join(home, 'Programs'), path.join(home, 'Temp', 'audio')];
  for (const folder of ['whisper.cpp-cuda', 'whisper.cpp/models']) await mkdir(path.join(programs, folder), { recursive: true });
  await mkdir(temp, { recursive: true });
  const model = path.join(programs, 'whisper.cpp', 'models', 'ggml-tiny.bin');
  const cli = path.join(programs, 'whisper.cpp', 'whisper-cli.exe');
  wav = path.join(temp, 'speech.wav');
  for (const file of [model, cli, path.join(programs, 'whisper.cpp-cuda', 'whisper-cli.exe')]) await writeFile(file, '');
  await writeFile(wav, Buffer.alloc(40_000));
  whisper = { cli, model, engine: 'cpu', args: [] };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.mocked(run).mockReset();
  await rm(path.dirname(home), { recursive: true, force: true });
});

describe('running Whisper', () => {
  it('gives it paths that it can open when the user’s name has letters like é or я', async () => {
    fakeWhisper();
    expect((await transcribe(whisper, wav, {})).segments).toEqual([{ start: 0, end: 1.5, text: 'Hello.' }]);
    const [, args, { cwd }] = vi.mocked(run).mock.lastCall!;
    const [model, audio] = ['-m', '-f'].map((name) => args[args.indexOf(name) + 1]);
    expect(args.filter((arg) => !PLAIN.test(arg))).toEqual([]);
    expect([path.resolve(cwd!, model), path.resolve(cwd!, audio)]).toEqual([whisper.model, wav]);
  });

  it('finds a folder that the paths look plain from, wherever Whisper and the temp folder are', () => {
    const local = 'C:\\Users\\José\\AppData\\Local';
    const [cli, model] = [`${local}\\Programs\\whisper.cpp\\whisper-cli.exe`, `${local}\\Programs\\whisper.cpp\\models\\ggml-tiny.bin`];
    const seen = [
      [cli, model, `${local}\\Temp\\x\\speech.wav`],
      [cli, model, 'C:\\Users\\JOS~1\\AppData\\Local\\Temp\\x\\speech.wav'], // Windows’ short name for the same folder
      ['D:\\whisper\\whisper-cli.exe', 'D:\\whisper\\ggml-tiny.bin', `${local}\\Temp\\x\\speech.wav`],
      ['D:\\whisper\\whisper-cli.exe', model, `${local}\\Temp\\x\\speech.wav`],
    ].map(([cliFile, ...files]) => {
      const { cwd, paths } = plainPaths(files, [cliFile, ...files].map((f) => path.dirname(f)));
      return [paths.every((p) => PLAIN.test(p)), ...paths.map((p) => path.resolve(cwd, p))].join() === [true, ...files].join();
    });
    expect(seen).toEqual([true, true, true, true]);
    expect(plainPaths(['C:\\a\\m.bin', 'D:\\b.wav'], ['C:\\c'])).toEqual({ cwd: 'C:\\c', paths: ['C:\\a\\m.bin', 'D:\\b.wav'] }); // plain already
  });

  it('goes on with the processor when the graphics card fails, also without a separate program for it', async () => {
    vi.stubEnv('LOCALAPPDATA', home);
    const cuda = path.join(home, 'Programs', 'whisper.cpp-cuda', 'whisper-cli.exe');
    const settings = { whisperPath: cuda, whisperModel: whisper.model };
    expect((await findWhisper(settings)).cpu).toEqual({ cli: whisper.cli, args: [] });
    await rm(whisper.cli);
    const found = await findWhisper(settings);
    expect(found.cpu).toEqual({ cli: cuda, args: ['-ng'] });
    fakeWhisper();
    vi.mocked(run).mockResolvedValueOnce({ code: 3, stdout: '', stderr: 'ggml_cuda_init: failed to initialize CUDA: out of memory' });
    const onFallback = vi.fn();
    expect(await transcribe(found, wav, { onFallback })).toMatchObject({ engine: 'cpu', segments: [{ text: 'Hello.' }] });
    expect(vi.mocked(run).mock.lastCall![1]).toContain('-ng');
    expect(onFallback).toHaveBeenCalledOnce();
  });

  it('isn’t asked about a video without sound', async () => {
    await writeFile(wav, '');
    expect(await transcribe(whisper, wav, {})).toEqual({ engine: 'cpu', segments: [] });
    expect(run).not.toHaveBeenCalled();
  });

  it('says what to do about a damaged model, and what went wrong instead of a line of Whisper’s help', async () => {
    fakeWhisper({ code: 3, stderr: 'whisper_model_load: invalid model data (bad magic)\nwhisper_init_with_params_no_state: failed to load model\nerror: failed to initialize whisper context\n' });
    await expect(transcribe(whisper, wav, {})).rejects.toThrow(`couldn’t load its model (${whisper.model}). The file may be damaged`);
    fakeWhisper({ code: 2, stderr: "error: input file not found 'x.wav'\n\nusage: whisper-cli [options] file0\n  -vo N,     --vad-samples-overlap         N [0.10   ] VAD samples overlap\n" });
    await expect(transcribe(whisper, wav, {})).rejects.toThrow("error: input file not found 'x.wav'");
  });

  it('explains a text that Whisper couldn’t save', async () => {
    for (const json of [null, '{"transcription": [']) {
      fakeWhisper({}, json);
      await rm(wav.replace('.wav', '.json'), { force: true });
      await expect(transcribe(whisper, wav, {})).rejects.toThrow('Whisper’s text couldn’t be read. The disk may be full.');
    }
  });

  it('doesn’t wait forever for the check for an NVIDIA card', async () => {
    vi.stubEnv('LOCALAPPDATA', home);
    vi.mocked(run).mockImplementation((_cmd, _args, o) => new Promise((_, reject) => o.signal && reject(new CancelledError()))); // it never answers
    const cli = await findWhisperCli();
    expect([cli, existsSync(cli!)]).toEqual([whisper.cli, true]);
  });

  it('keeps square brackets that are part of the code', () => {
    const text = (t: string) => parseWhisperJson({ transcription: [{ offsets: {}, text: t }] }).map((s) => s.text);
    expect(text(' then colors[index] and [Music] that’s it')).toEqual(['then colors[index] and that’s it']);
    expect(text(' [BLANK_AUDIO]')).toEqual([]);
  });
});
